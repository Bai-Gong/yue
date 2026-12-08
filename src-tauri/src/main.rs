#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod capture;

use audio::Audio;
use capture::Recorder;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};

async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> audio::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn open_audio(path: PathBuf) -> Result<Audio, String> {
    blocking(move || audio::open(&path)).await
}

#[tauri::command]
async fn write_audio(path: PathBuf, audio: Audio, bitrate_kbps: Option<u32>) -> Result<(), String> {
    blocking(move || audio::write(&path, &audio, bitrate_kbps)).await
}

#[tauri::command]
async fn open_audio_pcm(path: PathBuf) -> Result<Response, String> {
    blocking(move || Ok(Response::new(audio::open(&path)?.to_ipc()))).await
}

#[tauri::command]
async fn write_audio_pcm(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("需要二进制音频数据".into());
    };
    let bitrate_kbps = request
        .headers()
        .get("x-yue-bitrate")
        .map(|value| {
            value
                .to_str()
                .ok()
                .and_then(|text| text.parse::<u32>().ok())
                .ok_or_else(|| "导出码率必须是整数 kbps".to_owned())
        })
        .transpose()?;
    let bytes = body.clone();
    blocking(move || {
        let (length, payload) = bytes
            .split_at_checked(4)
            .ok_or_else(|| audio::invalid("音频数据头不完整"))?;
        let length = u32::from_le_bytes(length.try_into()?) as usize;
        let (path, data) = payload
            .split_at_checked(length)
            .ok_or_else(|| audio::invalid("文件路径数据不完整"))?;
        let path = Path::new(std::str::from_utf8(path)?);
        audio::write(path, &Audio::from_ipc(data)?, bitrate_kbps)
    })
    .await
}

#[tauri::command]
async fn start_recording(recorder: State<'_, Recorder>) -> Result<(), String> {
    let recorder = recorder.inner().clone();
    blocking(move || recorder.start()).await
}

#[tauri::command]
async fn stop_recording(recorder: State<'_, Recorder>) -> Result<Audio, String> {
    let recorder = recorder.inner().clone();
    blocking(move || recorder.stop()).await
}

#[tauri::command]
async fn stop_recording_pcm(recorder: State<'_, Recorder>) -> Result<Response, String> {
    let recorder = recorder.inner().clone();
    blocking(move || Ok(Response::new(recorder.stop()?.to_ipc()))).await
}

#[tauri::command]
async fn read_project(path: PathBuf) -> Result<String, String> {
    blocking(move || Ok(std::fs::read_to_string(path)?)).await
}

#[tauri::command]
async fn write_project(path: PathBuf, contents: String) -> Result<(), String> {
    blocking(move || {
        write_atomically(&path, |file| {
            file.write_all(contents.as_bytes())?;
            Ok(())
        })
    })
    .await
}

fn write_atomically(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> audio::Result<()>,
) -> audio::Result<()> {
    let folder = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut pending = tempfile::NamedTempFile::new_in(folder)?;
    write(pending.as_file_mut())?;
    pending.as_file().sync_all()?;
    pending.persist(path)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Recorder::default())
        .invoke_handler(tauri::generate_handler![
            open_audio,
            open_audio_pcm,
            write_audio,
            write_audio_pcm,
            start_recording,
            stop_recording,
            stop_recording_pcm,
            read_project,
            write_project,
        ])
        .run(tauri::generate_context!())
        .expect("百工·乐启动失败");
}
