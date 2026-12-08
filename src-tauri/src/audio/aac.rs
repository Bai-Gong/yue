use super::{Audio, Result, invalid, read_wav, write_wav};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use ye::codec::{
    AudioEncoderConfig, AudioFrame, CodecId, CodecParameters, CodecRegistry, Decoded, Decoder,
    Encoded, Encoder, EncoderConfig, Frame, MediaType, Packet,
};
use ye::codec_aac::{AacDecoder, AacEncoder, register_aac_encoder};
use ye::container::ContainerRegistry;
use ye::convert::{AudioEncodeSettings, convert, filter_ops};
use ye::pixfmt::{ChannelLayout, SampleFormat};
use ye::time::{Rational, Timestamp};

pub fn read_adts(mut input: impl Read + Seek) -> Result<Audio> {
    skip_id3(&mut input)?;
    let mut decoder = AacDecoder::new(&CodecParameters::new(CodecId::Aac, MediaType::Audio))?;
    let mut samples = Vec::new();
    let mut format = None;
    while let Some(packet) = next_packet(&mut input)? {
        decoder.feed(&packet)?;
        append_decoded(&mut decoder, &mut format, &mut samples)?;
    }
    decoder.flush();
    append_decoded(&mut decoder, &mut format, &mut samples)?;
    let (sample_rate, channels) = format.ok_or_else(|| invalid("没有可读取的 AAC 帧"))?;
    Audio::new(sample_rate, channels, samples)
}

fn skip_id3(input: &mut (impl Read + Seek)) -> Result<()> {
    let mut marker = [0; 3];
    input.read_exact(&mut marker)?;
    if &marker != b"ID3" {
        input.seek(SeekFrom::Start(0))?;
        return Ok(());
    }
    let mut info = [0; 7];
    input.read_exact(&mut info)?;
    let mut size = 0i64;
    for &byte in &info[3..] {
        if byte > 127 {
            return Err(invalid("AAC 文件标签长度无效").into());
        }
        size = size * 128 + i64::from(byte);
    }
    if info[0] == 4 && info[2] & 0x10 != 0 {
        size += 10;
    }
    input.seek(SeekFrom::Current(size))?;
    Ok(())
}

fn next_packet(input: &mut impl Read) -> Result<Option<Packet>> {
    let mut header = [0u8; 7];
    if input.read(&mut header[..1])? == 0 {
        return Ok(None);
    }
    input.read_exact(&mut header[1..])?;
    if header[0] != 0xff || header[1] & 0xf6 != 0xf0 {
        return Err(invalid("AAC 文件含无效或不受支持的 ADTS 帧").into());
    }
    let length = (usize::from(header[3] & 3) << 11)
        | (usize::from(header[4]) << 3)
        | (usize::from(header[5]) >> 5);
    if length < header.len() {
        return Err(invalid("AAC 帧长度无效").into());
    }
    let mut data = vec![0; length];
    data[..header.len()].copy_from_slice(&header);
    input.read_exact(&mut data[header.len()..])?;
    let mut packet = Packet::empty(0);
    packet.data = data.into();
    Ok(Some(packet))
}

fn append_decoded(
    decoder: &mut AacDecoder,
    format: &mut Option<(u32, u16)>,
    samples: &mut Vec<f32>,
) -> Result<()> {
    while let Decoded::Frame(frame) = decoder.pull()? {
        let Frame::Audio(frame) = frame else {
            return Err(invalid("AAC 解码器返回了非音频数据").into());
        };
        let current = (
            frame.sample_rate(),
            u16::try_from(frame.channel_layout().channels())?,
        );
        if *format.get_or_insert(current) != current || frame.format() != SampleFormat::F32 {
            return Err(invalid("AAC 音轨的采样率或声道发生了变化").into());
        }
        samples.extend(
            frame
                .data()
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(f32::from_le_bytes),
        );
    }
    Ok(())
}

pub fn write_adts(output: &mut impl Write, audio: &Audio, bitrate_bps: u32) -> Result<()> {
    let layout = if audio.channels == 1 {
        ChannelLayout::MONO
    } else {
        ChannelLayout::STEREO
    };
    let time_base = Rational::new(1, i32::try_from(audio.sample_rate)?);
    let mut encoder = AacEncoder::new(&EncoderConfig {
        codec: CodecId::Aac,
        time_base,
        bit_rate: Some(u64::from(bitrate_bps)),
        video: None,
        audio: Some(AudioEncoderConfig {
            sample_rate: audio.sample_rate,
            channel_layout: layout,
            format: SampleFormat::F32,
        }),
    })?;
    let channels = usize::from(audio.channels);
    let mut packets = 0;
    for (index, part) in audio.samples.chunks(1024 * channels).enumerate() {
        let mut frame = AudioFrame::new(
            SampleFormat::F32,
            layout,
            audio.sample_rate,
            part.len() / channels,
            Some(Timestamp::new(i64::try_from(index * 1024)?, time_base)),
        )?;
        for (bytes, sample) in frame.data_mut().chunks_exact_mut(4).zip(part) {
            bytes.copy_from_slice(&sample.to_le_bytes());
        }
        encoder.feed(&Frame::Audio(frame))?;
        packets += drain_adts(&mut encoder, output)?;
    }
    encoder.flush();
    packets += drain_adts(&mut encoder, output)?;
    if packets != (audio.samples.len() / channels).div_ceil(1024) {
        return Err(invalid("AAC 编码未写出全部音频帧").into());
    }
    Ok(())
}

fn drain_adts(encoder: &mut AacEncoder, output: &mut impl Write) -> Result<usize> {
    let mut packets = 0;
    while let Encoded::Packet(packet) = encoder.pull()? {
        output.write_all(&packet.data)?;
        packets += 1;
    }
    Ok(packets)
}

pub fn read_m4a(path: &Path) -> Result<Audio> {
    let input = BufReader::new(File::open(path)?);
    let mut decoded = tempfile::tempfile()?;
    ye::audio_export::write_wav(
        Box::new(input),
        Box::new(BufWriter::new(decoded.try_clone()?)),
        &ye::audio_export::WavExportOptions {
            stream_index: None,
            format: ye::codec_pcm::PcmFormat::F32,
        },
        &AtomicBool::new(false),
        &|_, _| {},
    )?;
    decoded.rewind()?;
    read_wav(BufReader::new(decoded))
}

pub fn write_m4a(output: File, audio: &Audio, bitrate_bps: u32) -> Result<()> {
    let mut source = tempfile::tempfile()?;
    write_wav(BufWriter::new(&mut source), audio, true)?;
    source.rewind()?;

    let mut containers = ContainerRegistry::new();
    ye::container::register_enabled(&mut containers);
    let mut codecs = CodecRegistry::new();
    ye::register_decoders(&mut codecs);
    register_aac_encoder(&mut codecs);
    convert(
        &containers,
        &codecs,
        Box::new(BufReader::new(source)),
        "mp4",
        Box::new(BufWriter::new(output)),
        None,
        &AudioEncodeSettings::Aac { bitrate_bps },
        filter_ops(),
        &|_, _| {},
        &AtomicBool::new(false),
    )?;
    Ok(())
}
