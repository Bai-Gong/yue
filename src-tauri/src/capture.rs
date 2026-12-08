use crate::audio::{Audio, Result, invalid};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};

#[derive(Clone, Default)]
pub struct Recorder {
    active: Arc<Mutex<Option<Capture>>>,
}

struct Capture {
    stop: mpsc::Sender<()>,
    worker: JoinHandle<Result<Audio>>,
}

impl Recorder {
    pub fn start(&self) -> Result<()> {
        let mut active = self.active.lock().map_err(|_| invalid("录音状态不可用"))?;
        if active.is_some() {
            return Err(invalid("录音正在进行").into());
        }
        #[cfg(target_os = "macos")]
        require_microphone_permission()?;
        let (ready, starting) = mpsc::sync_channel(0);
        let (stop, stopping) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("yue-capture".into())
            .spawn(move || record(ready, stopping))?;
        match starting.recv()? {
            Ok(()) => {
                *active = Some(Capture { stop, worker });
                Ok(())
            }
            Err(error) => {
                let _ = worker.join();
                Err(invalid(error).into())
            }
        }
    }

    pub fn stop(&self) -> Result<Audio> {
        let mut active = self.active.lock().map_err(|_| invalid("录音状态不可用"))?;
        let capture = active.take().ok_or_else(|| invalid("没有正在进行的录音"))?;
        let _ = capture.stop.send(());
        capture
            .worker
            .join()
            .map_err(|_| invalid("录音线程意外退出"))?
    }
}

#[cfg(target_os = "macos")]
fn require_microphone_permission() -> Result<()> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};

    // AVFoundation only accepts the system's audio or video media constant here.
    let audio =
        unsafe { AVMediaTypeAudio }.ok_or_else(|| invalid("macOS 无法检查麦克风授权状态"))?;
    let granted = match unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) } {
        AVAuthorizationStatus::Authorized => true,
        AVAuthorizationStatus::NotDetermined => {
            let (send, receive) = mpsc::channel();
            let callback = RcBlock::new(move |authorized: Bool| {
                let _ = send.send(authorized.as_bool());
            });
            // AVFoundation copies the escaping completion block before returning.
            unsafe {
                AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &callback)
            };
            // Leave the workbench usable if the system prompt never receives an answer.
            receive
                .recv_timeout(std::time::Duration::from_secs(60))
                .map_err(|_| {
                    std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "macOS 仍在等候麦克风授权。请处理系统提示，再重新开始录音。",
                    )
                })?
        }
        _ => false,
    };
    if !granted {
        return Err(io_permission_denied().into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn io_permission_denied() -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::PermissionDenied,
        "百工·乐未获麦克风权限。请在系统设置的「隐私与安全性 → 麦克风」中允许录音。",
    )
}

#[derive(Default)]
struct Recording {
    samples: Vec<f32>,
    failure: Option<String>,
}

fn input_stream<T>(
    device: &cpal::Device,
    config: StreamConfig,
    output_channels: usize,
    recording: Arc<Mutex<Recording>>,
) -> Result<Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let input_channels = usize::from(config.channels);
    let failure = recording.clone();
    Ok(device.build_input_stream::<T, _, _>(
        config,
        move |data, _| {
            let Ok(mut recording) = recording.lock() else {
                return;
            };
            if recording.failure.is_some() {
                return;
            }
            let additional = data.len() / input_channels * output_channels;
            if recording.samples.try_reserve(additional).is_err() {
                recording.failure = Some("录音内存不足".into());
                return;
            }
            for frame in data.chunks_exact(input_channels) {
                recording
                    .samples
                    .extend(frame[..output_channels].iter().map(|&value| {
                        let sample = f32::from_sample(value);
                        if sample.is_finite() {
                            sample.clamp(-1.0, 1.0)
                        } else {
                            0.0
                        }
                    }));
            }
        },
        move |error| {
            if let Ok(mut recording) = failure.lock() {
                recording.failure = Some(format!("录音设备中断：{error}"));
            }
        },
        None,
    )?)
}

fn device_stream(recording: Arc<Mutex<Recording>>) -> Result<(Stream, u32, u16)> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or_else(|| invalid("找不到默认麦克风"))?;
    let supported = device.default_input_config()?;
    let config = supported.config();
    let channels = config.channels.min(2);
    if channels == 0 {
        return Err(invalid("麦克风没有可用声道").into());
    }
    let rate = config.sample_rate;
    let count = usize::from(channels);
    let stream = match supported.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&device, config, count, recording),
        SampleFormat::F64 => input_stream::<f64>(&device, config, count, recording),
        SampleFormat::I8 => input_stream::<i8>(&device, config, count, recording),
        SampleFormat::I16 => input_stream::<i16>(&device, config, count, recording),
        SampleFormat::I24 => input_stream::<cpal::I24>(&device, config, count, recording),
        SampleFormat::I32 => input_stream::<i32>(&device, config, count, recording),
        SampleFormat::I64 => input_stream::<i64>(&device, config, count, recording),
        SampleFormat::U8 => input_stream::<u8>(&device, config, count, recording),
        SampleFormat::U16 => input_stream::<u16>(&device, config, count, recording),
        SampleFormat::U24 => input_stream::<cpal::U24>(&device, config, count, recording),
        SampleFormat::U32 => input_stream::<u32>(&device, config, count, recording),
        SampleFormat::U64 => input_stream::<u64>(&device, config, count, recording),
        format => Err(invalid(format!("麦克风采样格式不受支持：{format:?}")).into()),
    }?;
    stream.play()?;
    Ok((stream, rate, channels))
}

fn record(
    ready: mpsc::SyncSender<std::result::Result<(), String>>,
    stop: mpsc::Receiver<()>,
) -> Result<Audio> {
    let recording = Arc::new(Mutex::new(Recording::default()));
    let (stream, sample_rate, channels) = match device_stream(recording.clone()) {
        Ok(stream) => {
            ready.send(Ok(()))?;
            stream
        }
        Err(error) => {
            let _ = ready.send(Err(error.to_string()));
            return Err(error);
        }
    };
    let _ = stop.recv();
    drop(stream);

    let mut recording = recording.lock().map_err(|_| invalid("无法取得录音数据"))?;
    if let Some(failure) = recording.failure.take() {
        return Err(invalid(failure).into());
    }
    Audio::new(
        sample_rate,
        channels,
        std::mem::take(&mut recording.samples),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    #[ignore = "需要系统麦克风权限和可用的默认输入设备"]
    fn microphone_captures_five_seconds_at_the_device_sample_rate() {
        let recorder = Recorder::default();
        recorder.start().expect("打开默认输入设备");
        assert!(recorder.start().is_err(), "不能同时开启两次录音");
        std::thread::sleep(Duration::from_secs(5));
        let audio = recorder.stop().expect("结束录音并取得样本");
        assert!(recorder.stop().is_err(), "已结束的录音不可再次取得");
        let frames = audio.samples.len() / usize::from(audio.channels);
        let captured_seconds = frames as f64 / f64::from(audio.sample_rate);
        let peak = audio
            .samples
            .iter()
            .fold(0.0f32, |peak, value| peak.max(value.abs()));
        assert!(
            (4.8..=5.3).contains(&captured_seconds),
            "录得 {captured_seconds:.3} 秒"
        );
        assert!(peak > 0.0, "麦克风返回全零样本，请核对系统权限与输入设备");
        println!(
            "{captured_seconds:.3} 秒，{} Hz，{} 声道，峰值 {peak:.6}",
            audio.sample_rate, audio.channels
        );
    }
}
