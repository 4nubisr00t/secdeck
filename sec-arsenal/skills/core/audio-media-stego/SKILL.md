---
name: audio-media-stego
description: 音频、视频、图片与媒体文件隐写/频谱/元数据取证
---

# audio-media-stego

## 首步硬动作
1. 先用 file/exiftool/binwalk 识别容器与元数据，再用 strings 提取可见线索。
2. 看图先 view_image；音频看波形/频谱（sox/ffmpeg），视频抽帧并检查尾附加数据。
3. 把媒体哈希、提取命令、产物路径写入 board_commit_fact(kind=loot/flag)。

## 领域自然分裂点
- 频谱、LSB、容器附加数据互相独立时用 subagent_spawn 分别提取。
- 同一媒体存在密码线索与隐写通道两个假设时用 subagent_fork 分叉。

## 常见死坑与实跑验收标准
- 不要只跑一次 strings 就宣布无隐写；先确认文件真实格式与尾附加段。
- 大媒体处理输出易爆上下文，先落盘再用 grep/read 局部检查；连续两次无新证据即换通道。
- 验收：confirmed 需提取到可复现明文/flag/图像与对应命令产物路径。
