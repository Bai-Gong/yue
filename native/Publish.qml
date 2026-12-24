import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Dialogs as Files
import Baigong.Fang

Dialog {
    id: root
    property var dataModel: backend.info
    property string ext: ["wav", "flac", "mp3", "m4a", "aac"][format.currentIndex]
    readonly property bool compressed: format.currentIndex >= 2
    readonly property bool valid: scope.currentIndex === 0 ? dataModel.projectLength > 0 : scope.currentIndex === 1 ? dataModel.asset >= 0 : backend.transport.selection
    property bool analyzed: false
    function execute(action, url) {
        if (action === "analyze")
            analyzed = true;
        backend.publish(action, scope.currentIndex, url || "", Number(rate.currentText), channels.currentIndex + 1, Number(bitrate.currentText));
    }
    title: "混音出版"
    width: 500
    modal: true
    anchors.centerIn: parent
    closePolicy: backend.busy ? Popup.NoAutoClose : Popup.CloseOnEscape
    onAboutToShow: {
        scope.currentIndex = backend.transport.selection ? 2 : (dataModel.mix && dataModel.projectLength > 0 ? 0 : 1);
        analyzed = false;
    }
    onClosed: if (backend.playing)
        backend.stop()
    Files.FileDialog {
        id: output
        title: "导出音频"
        fileMode: Files.FileDialog.SaveFile
        defaultSuffix: root.ext
        nameFilters: [root.ext.toUpperCase() + " (*." + root.ext + ")"]
        onAccepted: root.execute("save", selectedFile)
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 12
        GridLayout {
            Layout.fillWidth: true
            columns: 2
            columnSpacing: 20
            rowSpacing: 10
            enabled: !backend.busy
            Caption {
                text: "输出范围"
            }
            ComboBox {
                id: scope
                model: ["整个工程", "当前素材", "当前选区"]
                Layout.fillWidth: true
                Accessible.name: "输出范围"
                onActivated: root.analyzed = false
            }
            Caption {
                text: "预设"
            }
            ComboBox {
                Layout.fillWidth: true
                Accessible.name: "出版预设"
                model: ["自定义", "播客成品 · MP3", "无损归档 · FLAC", "视频交接 · WAV", "平台上传 · M4A"]
                onActivated: i => {
                    if (i > 0) {
                        format.currentIndex = [0, 2, 1, 0, 3][i];
                        rate.currentIndex = 2;
                        channels.currentIndex = 1;
                        bitrate.currentIndex = 3;
                        root.analyzed = false;
                    }
                }
            }
            Caption {
                text: "文件格式"
            }
            ComboBox {
                id: format
                model: ["WAV · 24 位", "FLAC · 24 位", "MP3", "M4A · AAC-LC", "AAC · ADTS"]
                Layout.fillWidth: true
                Accessible.name: "文件格式"
                onActivated: root.analyzed = false
            }
            Caption {
                text: "采样率（Hz）"
            }
            ComboBox {
                id: rate
                model: ["32000", "44100", "48000", "96000"]
                currentIndex: 2
                Layout.fillWidth: true
                Accessible.name: "采样率"
                onActivated: root.analyzed = false
            }
            Caption {
                text: "声道"
            }
            ComboBox {
                id: channels
                model: ["单声道", "立体声"]
                currentIndex: 1
                Layout.fillWidth: true
                Accessible.name: "声道"
                onActivated: root.analyzed = false
            }
            Caption {
                visible: root.compressed
                text: "码率（kbps）"
            }
            ComboBox {
                id: bitrate
                visible: root.compressed
                model: ["96", "128", "160", "192", "256", "320"]
                currentIndex: 3
                Layout.fillWidth: true
                Accessible.name: "码率"
            }
        }
        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: !root.valid ? "此范围内没有可导出的音频。" : root.compressed && rate.currentIndex === 3 ? "压缩格式会重采样至 48 kHz。" : root.ext === "aac" ? "裸 AAC 会保留编码延迟和补齐。精确时长请用 M4A。" : "试听与文件导出共用同一份混缩设置。"
        }
        Label {
            visible: root.analyzed && !!root.dataModel.meters.lufs && !backend.busy
            text: (root.dataModel.meters.lufs || "—") + " LUFS     " + (root.dataModel.meters.truePeak || "—") + " dBTP"
            color: Theme.accent
            font.bold: true
        }
        RowLayout {
            Layout.fillWidth: true
            Command {
                text: backend.playing ? "停止" : "试听"
                enabled: root.valid && !backend.busy
                onClicked: backend.playing ? backend.stop() : root.execute("play")
            }
            Command {
                text: "检查响度"
                enabled: root.valid && !backend.busy
                onClicked: root.execute("analyze")
            }
            Item {
                Layout.fillWidth: true
            }
            Command {
                text: backend.busy ? "取消处理" : "关闭"
                onClicked: backend.busy ? backend.cancelJob() : root.close()
            }
            Command {
                text: backend.busy ? "处理中…" : "导出文件…"
                primary: true
                enabled: root.valid && !backend.busy
                onClicked: output.open()
            }
        }
    }
}
