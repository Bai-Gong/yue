use crate::write_atomically;
use claxon::FlacReader;
use flacenc::{
    bitsink::ByteSink, component::BitRepr, config::Encoder, error::Verify, source::MemSource,
};
use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::error::Error;
use std::f64::consts::PI;
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::path::Path;

mod aac;

pub(super) type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

pub(super) fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Audio {
    pub sample_rate: u32,
    pub channels: u16,
    pub samples: Vec<f32>,
}

impl Audio {
    pub fn new(sample_rate: u32, channels: u16, samples: Vec<f32>) -> Result<Self> {
        let audio = Self {
            sample_rate,
            channels,
            samples,
        };
        audio.validate()?;
        Ok(audio)
    }

    fn validate(&self) -> Result<()> {
        if !(8000..=192_000).contains(&self.sample_rate) || !(1..=32).contains(&self.channels) {
            return Err(invalid("不支持此采样率或声道数").into());
        }
        if self.samples.is_empty() || !self.samples.len().is_multiple_of(self.channels.into()) {
            return Err(invalid("音频为空或样本不完整").into());
        }
        if self.samples.iter().any(|sample| !sample.is_finite()) {
            return Err(invalid("音频含无效样本").into());
        }
        Ok(())
    }

    pub fn to_ipc(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(8 + self.samples.len() * 4);
        bytes.extend(self.sample_rate.to_le_bytes());
        bytes.extend(u32::from(self.channels).to_le_bytes());
        for sample in &self.samples {
            bytes.extend(sample.to_le_bytes());
        }
        bytes
    }

    pub fn from_ipc(bytes: &[u8]) -> Result<Self> {
        let (header, data) = bytes
            .split_at_checked(8)
            .ok_or_else(|| invalid("音频数据头不完整"))?;
        if !data.len().is_multiple_of(4) {
            return Err(invalid("音频样本数据不完整").into());
        }
        let sample_rate = u32::from_le_bytes(header[..4].try_into()?);
        let channels = u16::try_from(u32::from_le_bytes(header[4..].try_into()?))?;
        let samples = data
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(f32::from_le_bytes)
            .collect();
        Self::new(sample_rate, channels, samples)
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

pub fn open(path: &Path) -> Result<Audio> {
    match extension(path).as_str() {
        "wav" | "wave" => read_wav(BufReader::new(File::open(path)?)),
        "flac" => read_flac(BufReader::new(File::open(path)?)),
        "aac" => aac::read_adts(BufReader::new(File::open(path)?)),
        "m4a" | "mp4" => aac::read_m4a(path),
        "mp3" => {
            let decoded = ye::mp3::decode(&std::fs::read(path)?)?;
            Audio::new(decoded.sample_rate, decoded.channels, decoded.samples)
        }
        _ => Err(invalid("请选择 WAV、FLAC、AAC、M4A 或 MP3 文件").into()),
    }
}

pub fn write(path: &Path, audio: &Audio, bitrate_kbps: Option<u32>) -> Result<()> {
    audio.validate()?;
    let extension = extension(path);
    write_atomically(path, |file| match extension.as_str() {
        "wav" | "wave" => write_wav(BufWriter::new(file), audio, false),
        "flac" => write_flac(BufWriter::new(file), audio),
        "aac" | "m4a" => {
            let audio = prepare_compressed(audio)?;
            let bitrate = bitrate_kbps.unwrap_or(if audio.channels == 1 { 96 } else { 192 });
            if !(48..=320).contains(&bitrate) {
                return Err(invalid("AAC 导出码率需在 48 到 320 kbps 之间").into());
            }
            let bitrate_bps = bitrate * 1000;
            if extension == "aac" {
                let mut file = BufWriter::new(file);
                aac::write_adts(&mut file, &audio, bitrate_bps)?;
                file.flush()?;
                Ok(())
            } else {
                aac::write_m4a(file.try_clone()?, &audio, bitrate_bps)
            }
        }
        "mp3" => {
            let audio = prepare_compressed(audio)?;
            let bitrate = bitrate_kbps.unwrap_or(if audio.channels == 1 { 128 } else { 192 });
            let mut output = BufWriter::new(file);
            ye::mp3::encode(
                &mut output,
                &audio.samples,
                audio.sample_rate,
                audio.channels,
                bitrate,
            )?;
            output.flush()?;
            Ok(())
        }
        _ => Err(invalid("请选择 WAV、FLAC、AAC、M4A 或 MP3 作为导出格式").into()),
    })
}

fn read_wav(reader: impl Read) -> Result<Audio> {
    let mut reader = WavReader::new(reader)?;
    let spec = reader.spec();
    let samples = match spec.sample_format {
        SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<std::result::Result<Vec<_>, _>>()?,
        SampleFormat::Int => {
            let scale = 2f32.powi(i32::from(spec.bits_per_sample) - 1);
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 / scale))
                .collect::<std::result::Result<Vec<_>, _>>()?
        }
    };
    Audio::new(spec.sample_rate, spec.channels, samples)
}

fn write_wav(writer: impl Write + Seek, audio: &Audio, float: bool) -> Result<()> {
    let (bits_per_sample, sample_format) = if float {
        (32, SampleFormat::Float)
    } else {
        (24, SampleFormat::Int)
    };
    if audio
        .samples
        .len()
        .saturating_mul(usize::from(bits_per_sample / 8))
        > (u32::MAX - 68) as usize
    {
        return Err(invalid("导出超出了 WAV 的 4 GB 文件上限").into());
    }
    let mut writer = WavWriter::new(
        writer,
        WavSpec {
            channels: audio.channels,
            sample_rate: audio.sample_rate,
            bits_per_sample,
            sample_format,
        },
    )?;
    for &sample in &audio.samples {
        if float {
            writer.write_sample(sample)?;
        } else {
            writer.write_sample(pcm24(sample))?;
        }
    }
    writer.finalize()?;
    Ok(())
}

fn read_flac(input: impl Read) -> Result<Audio> {
    let mut reader = FlacReader::new(input)?;
    let info = reader.streaminfo();
    let scale = 2f32.powi(info.bits_per_sample as i32 - 1);
    let samples = reader
        .samples()
        .map(|sample| sample.map(|value| value as f32 / scale))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Audio::new(info.sample_rate, u16::try_from(info.channels)?, samples)
}

fn write_flac(mut output: impl Write, audio: &Audio) -> Result<()> {
    if audio.channels > 8 {
        return Err(invalid("FLAC 最多支持 8 个声道").into());
    }
    let pcm: Vec<i32> = audio.samples.iter().copied().map(pcm24).collect();
    let source =
        MemSource::from_samples(&pcm, audio.channels.into(), 24, audio.sample_rate as usize);
    let config = Encoder::default()
        .into_verified()
        .map_err(|(_, error)| error)?;
    let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|error| invalid(format!("FLAC 编码失败：{error}")))?;
    let mut sink = ByteSink::new();
    stream.write(&mut sink)?;
    output.write_all(sink.as_slice())?;
    output.flush()?;
    Ok(())
}

fn pcm24(sample: f32) -> i32 {
    ((sample * 8_388_608.0).round() as i32).clamp(-8_388_608, 8_388_607)
}

fn prepare_compressed(audio: &Audio) -> Result<std::borrow::Cow<'_, Audio>> {
    if audio.channels > 2 {
        return Err(
            invalid("AAC 和 MP3 导出需要单声道或立体声。可用多轨视图混缩为立体声。").into(),
        );
    }
    if matches!(audio.sample_rate, 32_000 | 44_100 | 48_000) {
        return Ok(std::borrow::Cow::Borrowed(audio));
    }
    Ok(std::borrow::Cow::Owned(resample(audio, 48_000)?))
}

fn resample(audio: &Audio, sample_rate: u32) -> Result<Audio> {
    let channels = usize::from(audio.channels);
    let frames = audio.samples.len() / channels;
    let ratio = f64::from(sample_rate) / f64::from(audio.sample_rate);
    let cutoff = ratio.min(1.0) * 0.95;
    let radius = (16.0 / cutoff).ceil() as isize;
    let total = ((frames as f64 * ratio).round() as usize).max(1);
    let mut samples = Vec::new();
    samples.try_reserve_exact(total * channels)?;
    let mut summed = vec![0.0; channels];
    for frame in 0..total {
        let at = frame as f64 / ratio;
        let center = at.floor() as isize;
        let start = (center - radius + 1).max(0);
        let end = (center + radius).min(frames as isize - 1);
        let mut gain = 0.0;
        summed.fill(0.0);
        for source in start..=end {
            let distance = source as f64 - at;
            let phase = PI * cutoff * distance;
            let sinc = if phase.abs() < 1e-9 {
                1.0
            } else {
                phase.sin() / phase
            };
            let coefficient = sinc * (0.5 + 0.5 * (PI * distance / radius as f64).cos());
            let base = source as usize * channels;
            for (sum, &sample) in summed.iter_mut().zip(&audio.samples[base..base + channels]) {
                *sum += f64::from(sample) * coefficient;
            }
            gain += coefficient;
        }
        samples.extend(summed.iter().map(|sum| (sum / gain) as f32));
    }
    Audio::new(sample_rate, audio.channels, samples)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn tone(rate: u32, frames: u32, channels: u16) -> Audio {
        let mut samples = Vec::new();
        for frame in 0..frames {
            let time = f64::from(frame) / f64::from(rate);
            for channel in 0..channels {
                let frequency = 311.0 + 166.0 * f64::from(channel);
                let envelope = (time * 40.0).min(1.0);
                samples.push((0.4 * envelope * (2.0 * PI * time * frequency).sin()) as f32);
            }
        }
        Audio::new(rate, channels, samples).unwrap()
    }

    #[test]
    fn pcm_transport_preserves_float_bits_and_rejects_partial_frames() {
        let audio = tone(48_000, 109, 2);
        let mut bytes = audio.to_ipc();
        let decoded = Audio::from_ipc(&bytes).unwrap();
        assert_eq!(audio.samples, decoded.samples);
        assert_eq!((decoded.sample_rate, decoded.channels), (48_000, 2));
        assert!(Audio::from_ipc(&bytes[0..7]).is_err());
        bytes.truncate(bytes.len() - 4);
        assert!(Audio::from_ipc(&bytes).is_err());
    }

    #[test]
    fn wav_and_flac_round_trip_to_a_24_bit_sample() {
        let audio = tone(48_000, 5_513, 2);
        let temporary = tempfile::tempdir().unwrap();
        for extension in ["wav", "flac"] {
            let path = temporary.path().join(format!("录音.{extension}"));
            write(&path, &audio, None).unwrap();
            let decoded = open(&path).unwrap();
            assert_eq!((decoded.sample_rate, decoded.channels), (48_000, 2));
            assert_eq!(decoded.samples.len(), audio.samples.len());
            assert!(
                audio
                    .samples
                    .iter()
                    .zip(decoded.samples)
                    .all(|(a, b)| (a - b).abs() < 1e-7)
            );
        }
    }

    #[test]
    fn compressed_formats_preserve_the_signal_and_container_duration() {
        let audio = tone(48_000, 6_137, 2);
        let temporary = tempfile::tempdir().unwrap();
        for extension in ["aac", "m4a", "mp3"] {
            let path = temporary.path().join(format!("发布.{extension}"));
            write(&path, &audio, None).unwrap();
            let decoded = open(&path).unwrap();
            assert_eq!((decoded.sample_rate, decoded.channels), (48_000, 2));
            let expected = if extension == "aac" {
                6_137usize.div_ceil(1024) * 1024
            } else {
                6_137
            };
            assert_eq!(decoded.samples.len() / 2, expected, "{extension}");
            assert!(
                decoded.samples.iter().any(|sample| sample.abs() > 0.2),
                "{extension}"
            );
        }
    }

    #[test]
    fn unsuccessful_encoding_preserves_an_existing_export() {
        let audio = tone(48_000, 1000, 4);
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("output.m4a");
        std::fs::write(&path, b"original").unwrap();
        assert!(write(&path, &audio, None).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(temporary.path()).unwrap().count(), 1);
    }

    #[test]
    fn compressed_exports_use_the_requested_bitrate() {
        let signal = tone(48_000, 8_193, 2);
        let temporary = tempfile::tempdir().unwrap();
        for extension in ["mp3", "aac", "m4a"] {
            let low = temporary.path().join(format!("low.{extension}"));
            let high = temporary.path().join(format!("high.{extension}"));
            write(&low, &signal, Some(128)).unwrap();
            write(&high, &signal, Some(256)).unwrap();
            let low_size = std::fs::metadata(&low).unwrap().len();
            let high_size = std::fs::metadata(&high).unwrap().len();
            assert!(
                high_size * 2 > low_size * 3,
                "{extension}: {low_size}/{high_size}"
            );
            assert_eq!(
                open(&low).unwrap().samples.len(),
                open(&high).unwrap().samples.len()
            );
            assert!(write(&high, &signal, Some(999)).is_err());
            assert_eq!(std::fs::metadata(&high).unwrap().len(), high_size);
        }
    }

    #[test]
    fn resampling_down_to_48khz_removes_out_of_band_content() {
        let audio = Audio::new(
            96_000,
            1,
            (0..4000)
                .map(|frame| (2.0 * PI * frame as f64 * 35_000.0 / 96_000.0).sin() as f32)
                .collect(),
        )
        .unwrap();
        let converted = resample(&audio, 48_000).unwrap();
        assert_eq!(converted.samples.len(), 2000);
        assert!(
            converted.samples[40..1960]
                .iter()
                .all(|sample| sample.abs() < 0.005)
        );
    }

    #[test]
    #[ignore = "需要本机安装 FFmpeg 以执行双向格式对照"]
    fn ffmpeg_reads_exports_and_yue_reads_ffmpeg_files() {
        let audio = tone(48_000, 17_917, 2);
        let temporary = tempfile::tempdir().unwrap();
        let wave = temporary.path().join("source.wav");
        write(&wave, &audio, None).unwrap();
        for (ext, codec) in [
            ("flac", "flac"),
            ("aac", "aac"),
            ("m4a", "aac"),
            ("mp3", "libmp3lame"),
        ] {
            let exported = temporary.path().join(format!("yue.{ext}"));
            write(&exported, &audio, None).unwrap();
            let decoded = Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(&exported)
                .args(["-f", "f32le", "-"])
                .output()
                .unwrap();
            assert!(
                decoded.status.success(),
                "{ext}: {}",
                String::from_utf8_lossy(&decoded.stderr)
            );
            assert!(
                decoded.stdout.len().abs_diff(audio.samples.len() * 4) < 1024 * 2 * 4,
                "{ext}"
            );

            let input = temporary.path().join(format!("ffmpeg.{ext}"));
            let generated = Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(&wave)
                .args(["-c:a", codec])
                .arg(&input)
                .output()
                .unwrap();
            assert!(
                generated.status.success(),
                "{ext}: {}",
                String::from_utf8_lossy(&generated.stderr)
            );
            let imported = open(&input).unwrap_or_else(|e| panic!("{ext}: {e}"));
            assert_eq!((imported.sample_rate, imported.channels), (48_000, 2));
            assert!(
                imported.samples.iter().any(|sample| sample.abs() > 0.2),
                "{ext}"
            );
        }
    }
}
