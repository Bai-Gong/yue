import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Baigong.Fang

Panel {
    id: root
    property var model: backend.info
    readonly property var config: model.settings
    readonly property var track: model.tracks[model.track] || ({})
    readonly property var clip: model.clip
    property int page: 0
    readonly property bool isMix: model.mix
    readonly property int selectedClip: model.selectedClip
    onIsMixChanged: page = isMix ? 3 : 0
    onSelectedClipChanged: if (isMix && selectedClip >= 0)
        page = 3
    function changePage(i) {
        page = i;
        scroll.contentItem.contentY = 0;
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 6
            Layout.rightMargin: 6
            Layout.preferredHeight: 44
            spacing: 0
            Command {
                visible: root.model.mix
                text: "轨道"
                checked: root.page === 3
                onClicked: root.changePage(3)
                Layout.fillWidth: true
            }
            Command {
                text: "效果"
                checked: root.page === 0
                onClicked: root.changePage(0)
                Layout.fillWidth: true
            }
            Command {
                text: "响度"
                checked: root.page === 1
                onClicked: root.changePage(1)
                Layout.fillWidth: true
            }
            Command {
                text: "修复"
                visible: !root.model.mix
                checked: root.page === 2
                onClicked: root.changePage(2)
                Layout.fillWidth: true
            }
        }
        Rectangle {
            color: Theme.line
            Layout.fillWidth: true
            Layout.preferredHeight: 1
        }
        ScrollView {
            id: scroll
            clip: true
            Layout.fillHeight: true
            Layout.fillWidth: true
            contentWidth: availableWidth
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            ColumnLayout {
                x: 13
                width: scroll.availableWidth - 29
                spacing: 10
                Item {
                    implicitHeight: 1
                }
                Label {
                    Layout.fillWidth: true
                    elide: Text.ElideMiddle
                    font.bold: true
                    text: root.page === 3 ? (root.track.name || "选择轨道") : root.model.mix ? "主输出" : root.model.assetName || "素材效果"
                    textFormat: Text.PlainText
                }
                ColumnLayout {
                    visible: root.page === 3
                    enabled: root.model.track >= 0
                    Layout.fillWidth: true
                    spacing: 8
                    Field {
                        Layout.fillWidth: true
                        text: root.track.name || ""
                        Accessible.name: "轨道名称"
                        onEditingFinished: if (text && text !== root.track.name)
                            backend.updateTrack(root.model.track, "name", text)
                    }
                    RowLayout {
                        Command {
                            text: "静音"
                            checked: !!root.track.mute
                            onClicked: backend.updateTrack(root.model.track, "mute", !root.track.mute)
                        }
                        Command {
                            text: "独奏"
                            checked: !!root.track.solo
                            onClicked: backend.updateTrack(root.model.track, "solo", !root.track.solo)
                        }
                        Command {
                            text: "待录"
                            checked: root.model.track === root.model.armed
                            onClicked: backend.action("arm")
                            hint: "录音结束时把片段放在此轨道的播放头位置"
                        }
                    }
                    Adjust {
                        label: "音量"
                        current: root.track.gain || 0
                        from: -60
                        onCommit: n => backend.updateTrack(root.model.track, "gain", n)
                    }
                    Adjust {
                        label: "声像"
                        current: root.track.pan || 0
                        from: -1
                        to: 1
                        increment: 0.01
                        unit: ""
                        onCommit: n => backend.updateTrack(root.model.track, "pan", n)
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        implicitHeight: 1
                        color: Theme.line
                    }
                    Caption {
                        visible: root.model.selectedClip < 0
                        text: "选择片段可调整入点、长度和淡化。"
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        visible: root.model.selectedClip >= 0
                        Field {
                            Layout.fillWidth: true
                            text: root.clip.name || ""
                            Accessible.name: "片段名称"
                            onEditingFinished: if (text !== root.clip.name)
                                backend.updateClip("name", text)
                        }
                        Repeater {
                            model: [["start", "起始时间"], ["offset", "素材入点"], ["length", "片段长度"], ["fadeIn", "淡入"], ["fadeOut", "淡出"]]
                            delegate: RowLayout {
                                required property var modelData
                                Layout.fillWidth: true
                                Caption {
                                    text: modelData[1]
                                    Layout.fillWidth: true
                                }
                                Field {
                                    implicitWidth: 110
                                    implicitHeight: 30
                                    text: Number(root.clip[modelData[0]] || 0).toFixed(4)
                                    Accessible.name: modelData[1] + "（秒）"
                                    onEditingFinished: if (isFinite(Number(text)) && text !== Number(root.clip[modelData[0]] || 0).toFixed(4))
                                        backend.updateClip(modelData[0], Number(text))
                                }
                                Caption {
                                    text: "秒"
                                }
                            }
                        }
                        RowLayout {
                            Command {
                                text: "交叉淡化"
                                onClicked: backend.action("crossfade")
                            }
                            Command {
                                text: "试听片段"
                                onClicked: backend.action("audition")
                            }
                        }
                        RowLayout {
                            Command {
                                text: "复制片段"
                                onClicked: backend.action("duplicate")
                            }
                            Command {
                                text: "移除片段"
                                destructive: true
                                onClicked: backend.action("delete")
                            }
                        }
                    }
                    Command {
                        text: "删除整条轨道"
                        enabled: root.model.tracks.length > 1
                        destructive: true
                        onClicked: backend.action("deleteTrack")
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    visible: root.page === 0
                    enabled: root.model.mix || root.model.asset >= 0
                    spacing: 8
                    ComboBox {
                        id: preset
                        Layout.fillWidth: true
                        model: ["效果预设", "播客人声", "室内混响", "重置效果"].concat(root.model.presets)
                        Accessible.name: "效果预设"
                        onActivated: i => {
                            if (i > 0 && i < 4)
                                backend.effect("preset", ["", "voice", "room", "reset"][i]);
                            else if (i >= 4)
                                backend.effect("stored", currentText);
                            currentIndex = 0;
                        }
                    }
                    Adjust {
                        label: "输出增益"
                        from: -60
                        to: 36
                        increment: 0.1
                        current: root.config.outputDb
                        onCommit: n => backend.effect("outputDb", n)
                    }
                    Repeater {
                        model: [
                            {
                                key: "eqEnabled",
                                name: "三段均衡",
                                knobs: [["lowDb", "低频", -12, 12, 0.5, " dB"], ["midDb", "中频", -12, 12, 0.5, " dB"], ["midFrequency", "中频位置", 80, 10000, 10, " Hz"], ["highDb", "高频", -12, 12, 0.5, " dB"]]
                            },
                            {
                                key: "compressorEnabled",
                                name: "动态压缩",
                                knobs: [["thresholdDb", "阈值", -60, 0, 1, " dB"], ["ratio", "压缩比", 1, 20, 0.5, " 倍"], ["attackMs", "启动时间", 0, 100, 1, " ms"], ["releaseMs", "释放时间", 20, 1000, 10, " ms"]]
                            },
                            {
                                key: "reverbEnabled",
                                name: "空间混响",
                                knobs: [["reverbMix", "湿声比例", 0, 100, 1, " %"], ["reverbDecaySeconds", "衰减时长", 0.2, 3, 0.1, " 秒"]]
                            }
                        ]
                        delegate: ColumnLayout {
                            id: fx
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 6
                            Rectangle {
                                Layout.fillWidth: true
                                implicitHeight: 1
                                color: Theme.line
                            }
                            Switch {
                                Layout.fillWidth: true
                                text: fx.modelData.name
                                checked: !!root.config[fx.modelData.key]
                                onClicked: backend.effect(fx.modelData.key, checked)
                            }
                            Repeater {
                                model: root.config[fx.modelData.key] ? fx.modelData.knobs : []
                                delegate: Adjust {
                                    required property var modelData
                                    label: modelData[1]
                                    from: modelData[2]
                                    to: modelData[3]
                                    increment: modelData[4]
                                    unit: modelData[5]
                                    current: root.config[modelData[0]]
                                    onCommit: n => backend.effect(modelData[0], n)
                                }
                            }
                        }
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        implicitHeight: 1
                        color: Theme.line
                    }
                    Label {
                        text: "音量包络"
                        font.bold: true
                    }
                    Caption {
                        text: "在播放头位置添加控制点"
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                    RowLayout {
                        Field {
                            id: pointGain
                            text: "0"
                            implicitWidth: 64
                            Accessible.name: "控制点增益"
                        }
                        Caption {
                            text: "dB"
                        }
                        Command {
                            text: "添加点"
                            onClicked: backend.effect("point", Number(pointGain.text))
                        }
                    }
                    Repeater {
                        model: root.config.envelope
                        delegate: RowLayout {
                            required property int index
                            required property var modelData
                            Layout.fillWidth: true
                            Command {
                                text: backend.clock(modelData.time)
                                onClicked: backend.seek(modelData.time)
                            }
                            Caption {
                                text: Number(modelData.gainDb).toFixed(1) + " dB"
                                Layout.fillWidth: true
                            }
                            Command {
                                text: "×"
                                hint: "删除控制点"
                                onClicked: backend.effect("removePoint", index)
                            }
                        }
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        Field {
                            id: presetName
                            placeholderText: "预设名"
                            Layout.fillWidth: true
                            implicitWidth: 64
                        }
                        Command {
                            text: "存为预设"
                            enabled: presetName.text.trim().length > 0
                            onClicked: {
                                backend.effect("savePreset", presetName.text);
                                presetName.clear();
                            }
                        }
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    visible: root.page === 1
                    spacing: 10
                    Label {
                        text: (root.model.meters.lufs || "—") + " LUFS"
                        font.pixelSize: 23
                        font.bold: true
                        color: Theme.accent
                    }
                    Caption {
                        text: root.model.meters.brief ? "短片段综合响度估计" : "综合响度"
                    }
                    Repeater {
                        model: [["truePeak", "真峰值", " dBTP"], ["peak", "采样峰值", " dBFS"], ["rms", "均方根", " dBFS"], ["momentary", "瞬时最大", " LUFS"], ["lra", "响度范围", " LU"]]
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            Caption {
                                text: modelData[1]
                                Layout.fillWidth: true
                            }
                            Label {
                                text: (root.model.meters[modelData[0]] || "—") + modelData[2]
                            }
                        }
                    }
                    Caption {
                        text: root.model.meters.source || ""
                        Layout.fillWidth: true
                        elide: Text.ElideMiddle
                    }
                    Command {
                        text: "分析整段"
                        enabled: root.model.length > 0
                        primary: true
                        onClicked: root.analyze("analyze")
                    }
                    RowLayout {
                        Caption {
                            text: "目标"
                        }
                        SpinBox {
                            id: target
                            from: -40
                            to: -6
                            value: -16
                            editable: true
                            Layout.fillWidth: true
                        }
                        Caption {
                            text: "LUFS"
                        }
                    }
                    Command {
                        text: "对齐响度"
                        enabled: root.model.length > 0
                        onClicked: root.analyze("match")
                    }
                    Caption {
                        text: "仅调整输出增益，真峰值上限为 −1 dBTP。"
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    visible: root.page === 2
                    enabled: !root.model.mix && root.model.asset >= 0
                    spacing: 10
                    Caption {
                        text: backend.transport.selection ? "处理波形选区" : "处理整个素材"
                    }
                    Adjust {
                        id: amount
                        label: "衰减"
                        from: 3
                        to: 30
                        current: 15
                        increment: 1
                        onCommit: n => current = n
                    }
                    Command {
                        text: "背景降噪"
                        onClicked: backend.fix("denoise", amount.current, 0, 0)
                    }
                    Command {
                        text: "消除咔嗒声"
                        onClicked: backend.fix("declick", amount.current, 0, 0)
                    }
                    RowLayout {
                        Command {
                            text: "去除 50 Hz"
                            onClicked: backend.fix("dehum50", amount.current, 0, 0)
                        }
                        Command {
                            text: "去除 60 Hz"
                            onClicked: backend.fix("dehum60", amount.current, 0, 0)
                        }
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        implicitHeight: 1
                        color: Theme.line
                    }
                    Command {
                        text: backend.spectrumVisible ? "切回波形" : "查看频谱"
                        onClicked: backend.action("spectrum")
                    }
                    RowLayout {
                        Field {
                            id: low
                            implicitWidth: 64
                            Layout.fillWidth: true
                            text: "1000"
                            Accessible.name: "频带下限"
                        }
                        Caption {
                            text: "至"
                        }
                        Field {
                            id: high
                            implicitWidth: 64
                            Layout.fillWidth: true
                            text: "2500"
                            Accessible.name: "频带上限"
                        }
                        Caption {
                            text: "Hz"
                        }
                    }
                    Command {
                        text: "衰减指定频带"
                        onClicked: backend.fix("spectral", amount.current, Number(low.text), Number(high.text))
                    }
                }
                Item {
                    implicitHeight: 10
                }
            }
        }
    }
    function analyze(type) {
        backend.publish(type, model.mix ? 0 : 1, "", model.mix ? 48000 : model.rate, model.mix ? 2 : Math.min(model.channels, 2), 192, target.value);
    }
}
