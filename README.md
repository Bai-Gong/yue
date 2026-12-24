# 百工·乐 (Yue)

面向播客、配音和有声书的桌面音频工作站。可在波形视图粗剪录音，在编排视图添加垫乐与混音，再从出版视图检查响度并导出音频。

## Qt 桌面预览

[构建、使用与验证](native/README.md) · Qt Quick、QML、C++20。原生版通过冶读写音频和访问设备。两个版本不要同时写同一 .yue 工程。以下保留原有 Tauri 版本的说明。

## 本地运行

安装 Node.js 22.12+、Rust 和对应平台的 Tauri 构建依赖后运行：

```sh
npm ci
npm run tauri -- dev
```

`npm run tauri -- build` 打包桌面应用。`npm run build` 和 `npm test` 检查前端，`cargo test --manifest-path src-tauri/Cargo.toml --locked` 检查原生音频读写。FFmpeg 仅用于独立对照测试：

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked ffmpeg_reads_exports_and_yue_reads_ffmpeg_files -- --ignored
```

## 使用

- **波形**打开 WAV、FLAC、MP3、AAC 或 M4A，拖选区间后剪切、裁剪、淡入淡出或循环试听。录音使用当前系统默认输入设备。macOS 首次录音需要授权。
- **编排**将素材放进独立轨道，拖动片段，调整淡化、声像、音量和主输出包络。`.yue` 工程包含素材音频和编辑状态，复制工程文件即可带走工程。
- **混音出版**可试听实际混缩，检查综合响度和真峰值，按整段或选区导出 WAV、FLAC、MP3、M4A 或 AAC。效果区支持均衡、压缩、混响、频谱衰减、噪声修复和批量 WAV 输出。

产品分析和验收记录见 [产品分析](docs/产品分析.md) 与 [目标与里程碑](docs/目标与里程碑.md)。

属于「百工」项目集群，约定参见上级目录 [AGENTS.md](../AGENTS.md)。
