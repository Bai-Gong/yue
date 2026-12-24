# 百工·乐原生版

使用 C++20、Qt 6.10 和 CMake 3.24 以上。请先安装独立构建的 Fang 0.1.0 和 Ye 0.1.0，并将两个安装前缀和 Qt 目录加入 CMAKE_PREFIX_PATH。

```sh
cmake -S native -B build-native -DCMAKE_BUILD_TYPE=Release
cmake --build build-native
ctest --test-dir build-native --output-on-failure
```

工程延用 v1 JSON，内嵌交错 float 样本。测试文件 v1.yue 来自旧版 serializeProject，包含立体声、标记、包络和独奏轨。首次覆盖已有工程前保留同目录的 .bak 副本，写入采用同目录原子替换。不要让两个版本同时写入同一工程。单个文件解码与工程重开限制为 128 Mi 个采样值，JSON 文件上限 768 MiB。大工程建议分段编辑。

WAV、FLAC 默认 24 位，MP3、M4A、AAC 以单声道或立体声输出。裸 AAC 保留首尾编解码延迟和补齐，按原时长交付优先选用 M4A。设备与编解码使用冶的 C++ 库。响度测量沿用旧版的分段门限和真峰值估算，少于 400 毫秒的片段只作估计。压缩器和混响使用新的滤波实现，与浏览器的 Web Audio 同参数结果有差异。
