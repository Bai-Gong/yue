import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs
import Baigong.Fang
import Baigong.Yue

Workspace {
    id: root
    readonly property var info: backend.info
    readonly property var transport: backend.transport
    readonly property bool ready: !backend.busy && !backend.recording
    readonly property bool waveSelected: ready && !info.mix && transport.selection
    readonly property bool editing: root.activeFocusItem instanceof TextInput
    property bool forceQuit: false
    property string message: ""
    minimumWidth: 1000
    minimumHeight: 650
    title: (backend.modified ? "•  " : "") + info.name + "  —  百工·乐"
    openFilters: ["音频与工程 (*.wav *.wave *.mp3 *.flac *.aac *.latm *.m4a *.mp4 *.mov *.yue)", "乐工程 (*.yue)", "所有文件 (*)"]
    multiple: FileDialog.OpenFiles
    acceptDrops: ready
    statusText: backend.busy ? backend.job + "…" : backend.recording ? "正在录音    " + backend.clock(transport.recorded) : message || (info.path || "将音频文件拖入窗口，或打开 .yue 工程")
    detailText: (info.mix ? "多轨编排" : info.asset < 0 ? "波形编辑" : info.rate + " Hz    " + info.channels + " 声道") + "     " + Math.round(transport.zoom * 100) + "%"
    function check(kind, urls) {
        if (!ready)
            return;
        if (backend.modified) {
            discard.next = kind;
            discard.urls = urls || [];
            discard.open();
        } else
            proceed(kind, urls);
    }
    function proceed(kind, urls) {
        if (kind === "open")
            backend.files(urls);
        if (kind === "new")
            backend.action("new");
        if (kind === "quit") {
            forceQuit = true;
            root.close();
        }
    }
    function save(asCopy) {
        if (asCopy || !info.path)
            saveDialog.open();
        else
            backend.save();
    }
    onClosing: e => {
        if (!ready) {
            e.accepted = false;
            root.report("先停止录音或等待处理结束。");
            return;
        }
        if (!forceQuit && backend.modified) {
            e.accepted = false;
            check("quit");
        }
    }
    property var incoming: []
    function openExternal(url: url) {
        incoming = incoming.concat([url]);
        route.restart();
    }
    Timer {
        id: route
        interval: 25
        onTriggered: {
            const files = root.incoming;
            root.incoming = [];
            root.filesChosen(files);
        }
    }
    onFilesChosen: files => {
        if (Array.from(files).some(f => String(f).toLowerCase().endsWith(".yue")))
            check("open", files);
        else
            backend.files(files);
    }
    Connections {
        target: backend
        function onFailed(reason) {
            discard.waiting = false;
            root.report(reason);
        }
        function onJobChanged() {
            if (!backend.busy)
                discard.waiting = false;
        }
        function onNotice(text) {
            root.message = text;
            hideMessage.restart();
        }
        function onSavedProject() {
            if (discard.waiting) {
                discard.waiting = false;
                root.proceed(discard.next, discard.urls);
            }
        }
    }
    Timer {
        id: hideMessage
        interval: 5000
        onTriggered: root.message = ""
    }
    Dialog {
        id: discard
        property string next
        property var urls: []
        property bool waiting: false
        modal: true
        title: "当前工程有未保存的改动"
        anchors.centerIn: parent
        standardButtons: Dialog.Save | Dialog.Discard | Dialog.Cancel
        onAccepted: {
            waiting = true;
            root.save(false);
        }
        onDiscarded: {
            close();
            root.proceed(next, urls);
        }
        onRejected: waiting = false
    }
    FileDialog {
        id: saveDialog
        fileMode: FileDialog.SaveFile
        title: "保存乐工程"
        nameFilters: ["乐工程 (*.yue)"]
        defaultSuffix: "yue"
        onAccepted: backend.save(selectedFile)
        onRejected: discard.waiting = false
    }
    FolderDialog {
        id: batchFolder
        title: "选择批量 WAV 输出目录"
        onAccepted: backend.batch(selectedFolder)
    }
    Publish {
        id: publishDialog
        objectName: "publishDialog"
    }
    Action {
        id: create
        text: "新建工程"
        shortcut: StandardKey.New
        enabled: root.ready
        onTriggered: root.check("new")
    }
    Action {
        id: open
        text: "打开…"
        shortcut: StandardKey.Open
        enabled: root.ready
        onTriggered: root.chooseFiles()
    }
    Action {
        id: saveFile
        text: "保存"
        shortcut: StandardKey.Save
        enabled: root.ready
        onTriggered: root.save(false)
    }
    Action {
        id: saveAs
        text: "另存为…"
        shortcut: StandardKey.SaveAs
        enabled: root.ready
        onTriggered: root.save(true)
    }
    Action {
        id: undo
        text: "撤销"
        shortcut: StandardKey.Undo
        enabled: root.ready && root.info.canUndo && !root.editing
        onTriggered: backend.action("undo")
    }
    Action {
        id: redo
        text: "重做"
        shortcut: StandardKey.Redo
        enabled: root.ready && root.info.canRedo && !root.editing
        onTriggered: backend.action("redo")
    }
    Action {
        id: cut
        text: "剪切"
        shortcut: StandardKey.Cut
        enabled: root.waveSelected && !root.editing
        onTriggered: backend.action("cut")
    }
    Action {
        id: copy
        text: "复制"
        shortcut: StandardKey.Copy
        enabled: root.waveSelected && !root.editing
        onTriggered: backend.action("copy")
    }
    Action {
        id: paste
        text: "粘贴"
        shortcut: StandardKey.Paste
        enabled: root.ready && root.info.canPaste && root.info.asset >= 0 && !root.info.mix && !root.editing
        onTriggered: backend.action("paste")
    }
    Action {
        id: publish
        text: "混音出版"
        shortcut: "Ctrl+E"
        enabled: root.ready && root.info.assets.length
        onTriggered: publishDialog.open()
    }
    Action {
        id: play
        text: backend.playing ? "停止" : "播放"
        shortcut: "Space"
        enabled: root.ready && root.info.length > 0 && !root.editing
        onTriggered: backend.action("play")
    }
    Action {
        id: mark
        text: "添加标记"
        shortcut: "M"
        enabled: root.ready && (root.info.mix || root.info.asset >= 0) && !root.editing
        onTriggered: backend.marker(-1, "")
    }
    Action {
        id: erase
        text: "删除"
        shortcut: "Backspace"
        enabled: root.ready && !root.editing && (root.info.mix ? root.info.selectedClip >= 0 : root.waveSelected)
        onTriggered: backend.action("delete")
    }
    menuBar: MenuBar {
        Menu {
            title: "文件"
            MenuItem {
                action: create
            }
            MenuItem {
                action: open
            }
            MenuItem {
                action: saveFile
            }
            MenuItem {
                action: saveAs
            }
            MenuSeparator {}
            MenuItem {
                action: publish
            }
            MenuItem {
                text: "批量输出 WAV…"
                enabled: root.ready && root.info.assets.length
                onTriggered: batchFolder.open()
            }
        }
        Menu {
            title: "编辑"
            MenuItem {
                action: undo
            }
            MenuItem {
                action: redo
            }
            MenuSeparator {}
            MenuItem {
                action: cut
            }
            MenuItem {
                action: copy
            }
            MenuItem {
                action: paste
            }
            MenuItem {
                action: erase
            }
            MenuItem {
                action: Action {
                    text: "全选"
                    shortcut: StandardKey.SelectAll
                    enabled: root.ready && root.info.length > 0 && !root.editing
                    onTriggered: backend.action("all")
                }
            }
            MenuItem {
                action: Action {
                    text: "取消选区"
                    shortcut: "Ctrl+D"
                    enabled: root.ready
                    onTriggered: backend.action("none")
                }
            }
        }
        Menu {
            title: "音频"
            MenuItem {
                action: play
            }
            MenuItem {
                action: mark
            }
            MenuItem {
                text: "反转选区"
                enabled: root.waveSelected
                onTriggered: backend.action("reverse")
            }
            MenuItem {
                text: "静音选区"
                enabled: root.waveSelected
                onTriggered: backend.action("silence")
            }
            MenuItem {
                text: "查看频谱"
                enabled: root.ready && !root.info.mix && root.info.asset >= 0
                onTriggered: backend.action("spectrum")
            }
            MenuItem {
                text: "添加轨道"
                enabled: root.ready
                onTriggered: backend.action("track")
            }
        }
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        Strip {
            Layout.fillWidth: true
            Label {
                text: "百工·乐"
                font.pixelSize: 16
                font.bold: true
                color: Theme.accent
                rightPadding: 12
            }
            Command {
                action: open
            }
            Command {
                action: saveFile
            }
            Rectangle {
                color: Theme.line
                implicitWidth: 1
                implicitHeight: 20
            }
            Command {
                action: undo
            }
            Command {
                action: redo
            }
            Item {
                Layout.fillWidth: true
            }
            Command {
                text: "波形"
                checked: !root.info.mix
                enabled: root.ready
                onClicked: backend.mode(false)
            }
            Command {
                text: "多轨编排"
                checked: root.info.mix
                enabled: root.ready
                onClicked: {
                    backend.mode(true);
                    inspector.changePage(3);
                }
            }
            Item {
                Layout.fillWidth: true
            }
            BusyIndicator {
                implicitWidth: 24
                implicitHeight: 24
                running: backend.busy
                visible: running
            }
            Command {
                text: "取消"
                visible: backend.busy
                onClicked: backend.cancelJob()
            }
            Command {
                primary: true
                action: publish
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0
            Panel {
                Layout.preferredWidth: root.width > 1150 ? 214 : 180
                Layout.fillHeight: true
                enabled: root.ready
                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 12
                    spacing: 9
                    Field {
                        Layout.fillWidth: true
                        text: root.info.name
                        Accessible.name: "工程名称"
                        font.bold: true
                        onEditingFinished: if (text !== root.info.name)
                            backend.action("name", text)
                    }
                    RowLayout {
                        Label {
                            text: "素材"
                            font.bold: true
                            Layout.fillWidth: true
                        }
                        Caption {
                            text: String(root.info.assets.length)
                        }
                        Command {
                            text: "＋"
                            hint: "导入音频"
                            onClicked: root.chooseFiles()
                        }
                    }
                    Field {
                        id: search
                        Layout.fillWidth: true
                        placeholderText: "搜索素材"
                        visible: root.info.assets.length > 0
                    }
                    ListView {
                        id: assets
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        Layout.minimumHeight: 65
                        clip: true
                        spacing: 3
                        model: root.info.assets
                        ScrollBar.vertical: ScrollBar {}
                        Label {
                            anchors.centerIn: parent
                            visible: !assets.count
                            text: "还没有素材"
                            font.pixelSize: 12
                            color: Theme.dim
                        }
                        delegate: Rectangle {
                            id: assetRow
                            required property int index
                            required property var modelData
                            width: ListView.view.width
                            height: visible ? 60 : 0
                            radius: 6
                            visible: modelData.name.toLowerCase().includes(search.text.toLowerCase())
                            color: root.info.asset === index ? Theme.soft : sourceMouse.containsMouse ? Theme.canvas : "transparent"
                            MouseArea {
                                id: sourceMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: backend.mode(false, assetRow.index)
                                onDoubleClicked: backend.mode(false, assetRow.index)
                            }
                            Column {
                                anchors.verticalCenter: parent.verticalCenter
                                x: 9
                                width: parent.width - 50
                                spacing: 4
                                Label {
                                    width: parent.width
                                    elide: Text.ElideMiddle
                                    text: assetRow.modelData.name
                                    textFormat: Text.PlainText
                                    font.bold: true
                                }
                                Caption {
                                    width: parent.width
                                    elide: Text.ElideRight
                                    text: assetRow.modelData.length + " · " + assetRow.modelData.channels + " 声道"
                                }
                            }
                            Command {
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                text: "＋"
                                hint: "添加到选中轨道"
                                onClicked: {
                                    backend.action("add", assetRow.index);
                                    inspector.changePage(3);
                                }
                            }
                        }
                    }
                    Rectangle {
                        color: Theme.line
                        implicitHeight: 1
                        Layout.fillWidth: true
                    }
                    RowLayout {
                        Label {
                            text: "标记"
                            font.bold: true
                            Layout.fillWidth: true
                        }
                        Command {
                            text: "＋"
                            hint: "在播放头添加标记 (M)"
                            enabled: root.info.mix || root.info.asset >= 0
                            onClicked: backend.marker(-1, "")
                        }
                    }
                    ListView {
                        id: markers
                        Layout.fillWidth: true
                        Layout.preferredHeight: Math.min(root.height * .22, 160)
                        clip: true
                        spacing: 4
                        model: root.info.markers
                        ScrollBar.vertical: ScrollBar {}
                        Caption {
                            width: parent.width
                            visible: !markers.count
                            text: "按 M 记录当前位置"
                            wrapMode: Text.Wrap
                        }
                        delegate: RowLayout {
                            id: markerRow
                            required property int index
                            required property var modelData
                            width: ListView.view.width
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 0
                                Command {
                                    text: backend.clock(markerRow.modelData.time)
                                    implicitHeight: 24
                                    onClicked: backend.seek(markerRow.modelData.time)
                                }
                                Field {
                                    Layout.fillWidth: true
                                    implicitWidth: 80
                                    text: markerRow.modelData.name
                                    Accessible.name: "标记名称"
                                    onEditingFinished: if (text !== markerRow.modelData.name)
                                        backend.marker(markerRow.index, text)
                                }
                            }
                            Command {
                                text: "×"
                                hint: "删除标记"
                                onClicked: backend.marker(markerRow.index, "")
                            }
                        }
                    }
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0
                Strip {
                    Layout.fillWidth: true
                    spacing: 1
                    implicitHeight: 44
                    enabled: root.ready
                    Command {
                        visible: !root.info.mix
                        action: cut
                    }
                    Command {
                        visible: !root.info.mix
                        action: copy
                    }
                    Command {
                        visible: !root.info.mix
                        action: paste
                    }
                    Command {
                        visible: !root.info.mix
                        text: "裁剪"
                        enabled: root.waveSelected
                        hint: "只保留选区"
                        onClicked: backend.action("trim")
                    }
                    Command {
                        visible: !root.info.mix
                        text: "淡入"
                        enabled: root.waveSelected
                        onClicked: backend.action("fadeIn")
                    }
                    Command {
                        visible: !root.info.mix
                        text: "淡出"
                        enabled: root.waveSelected
                        onClicked: backend.action("fadeOut")
                    }
                    Command {
                        visible: !root.info.mix
                        text: "静音"
                        enabled: root.waveSelected
                        onClicked: backend.action("silence")
                    }
                    Command {
                        visible: root.info.mix
                        text: "＋ 轨道"
                        onClicked: backend.action("track")
                    }
                    Command {
                        visible: root.info.mix
                        text: "分割"
                        enabled: root.info.selectedClip >= 0
                        onClicked: backend.action("split")
                    }
                    Command {
                        visible: root.info.mix
                        action: erase
                    }
                    Command {
                        visible: root.info.mix
                        text: "吸附"
                        checked: backend.snap
                        onClicked: backend.snap = !backend.snap
                        hint: "以 0.1 秒为单位移动片段"
                    }
                    Item {
                        Layout.fillWidth: true
                    }
                    Command {
                        text: "−"
                        hint: "缩小"
                        enabled: root.transport.zoom > 1
                        onClicked: backend.scale(-1)
                    }
                    Command {
                        text: "＋"
                        hint: "放大"
                        enabled: root.info.length > 0
                        onClicked: backend.scale(1)
                    }
                    Command {
                        text: root.transport.selection ? "选区" : "适合"
                        hint: "缩放到选区或整个工程"
                        enabled: root.info.length > 0
                        onClicked: backend.scale(0)
                    }
                }
                Rectangle {
                    color: "#12252d"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    Flickable {
                        id: view
                        anchors.fill: parent
                        clip: true
                        contentWidth: width
                        contentHeight: root.info.mix ? Math.max(height, 32 + root.info.tracks.length * 92) : height
                        boundsBehavior: Flickable.StopAtBounds
                        acceptedButtons: Qt.NoButton
                        ScrollBar.vertical: ScrollBar {}
                        WaveView {
                            id: surface
                            objectName: "wave"
                            studio: backend
                            width: view.width
                            height: view.contentHeight
                            enabled: root.ready
                            Accessible.role: Accessible.Canvas
                            Accessible.name: root.info.mix ? "多轨编排编辑器" : "波形编辑器"
                        }
                    }
                    ColumnLayout {
                        anchors.centerIn: parent
                        visible: root.info.asset < 0 && !root.info.mix
                        spacing: 14
                        Row {
                            Layout.alignment: Qt.AlignHCenter
                            spacing: 5
                            height: 70
                            Repeater {
                                model: [8, 17, 31, 21, 45, 65, 36, 18, 50, 76, 60, 28, 13, 33, 49, 25, 12, 8]
                                delegate: Rectangle {
                                    required property int modelData
                                    required property int index
                                    width: 4
                                    radius: 2
                                    height: modelData
                                    y: (76 - height) / 2
                                    color: index < 9 ? "#80dcbb" : "#86c8eb"
                                }
                            }
                        }
                        Label {
                            text: "打开一段音频"
                            font.pixelSize: 21
                            font.bold: true
                            color: "#f0f8f6"
                            Layout.alignment: Qt.AlignHCenter
                        }
                        Label {
                            text: "拖入 WAV、FLAC、MP3、AAC 或 M4A"
                            color: "#aac4c9"
                            Layout.alignment: Qt.AlignHCenter
                        }
                        RowLayout {
                            Layout.alignment: Qt.AlignHCenter
                            Command {
                                text: "导入音频…"
                                primary: true
                                enabled: root.ready
                                onClicked: root.chooseFiles()
                            }
                            Command {
                                text: backend.recording ? "停止录音" : "开始录音"
                                primary: true
                                enabled: !backend.busy
                                onClicked: backend.record()
                            }
                        }
                    }
                    Label {
                        visible: root.info.mix && root.info.projectLength === 0
                        anchors.centerIn: parent
                        anchors.horizontalCenterOffset: 48
                        text: root.info.assets.length ? "点击素材旁的 ＋ 添加到所选轨道" : "导入素材后，点击 ＋ 添加片段"
                        color: "#b3ccd0"
                    }
                }
                Slider {
                    Layout.fillWidth: true
                    implicitHeight: 20
                    visible: root.transport.zoom > 1
                    from: 0
                    to: Math.max(0, root.transport.extent - root.transport.span)
                    value: root.transport.begin
                    Accessible.name: "滚动时间线"
                    onMoved: backend.scroll(value)
                }
                Strip {
                    Layout.fillWidth: true
                    implicitHeight: 40
                    Caption {
                        Layout.fillWidth: true
                        elide: Text.ElideRight
                        text: root.transport.selection ? "选区    " + backend.clock(root.transport.start) + "  –  " + backend.clock(root.transport.end) + "    ·    " + backend.clock(root.transport.end - root.transport.start) : root.info.mix ? "按住 Shift 拖选区间，双击片段打开波形" : "拖动选择区间，双击全选"
                    }
                    Command {
                        text: "取消选区"
                        visible: root.transport.selection
                        onClicked: backend.action("none")
                    }
                    Command {
                        text: "全显"
                        visible: root.transport.zoom > 1
                        onClicked: backend.action("fit")
                    }
                    Caption {
                        text: "总长  " + backend.clock(root.info.length)
                    }
                }
            }
            Inspector {
                id: inspector
                enabled: root.ready
                Layout.preferredWidth: root.width > 1150 ? 268 : 244
                Layout.fillHeight: true
            }
        }
        Strip {
            Layout.fillWidth: true
            implicitHeight: 62
            Command {
                text: "|◀"
                hint: "回到起点"
                enabled: root.ready
                onClicked: backend.seek(0)
            }
            Command {
                text: backend.playing ? "■  停止" : "▶  播放"
                primary: true
                enabled: root.ready && root.info.length > 0
                onClicked: backend.action("play")
            }
            Command {
                text: "循环"
                checked: backend.loop
                enabled: root.ready && !backend.playing
                onClicked: backend.loop = !backend.loop
            }
            Command {
                text: backend.recording ? "■  停止录音" : "●  录音"
                enabled: !backend.busy
                destructive: true
                onClicked: backend.record()
            }
            Item {
                Layout.fillWidth: true
            }
            Label {
                text: backend.recording ? backend.clock(root.transport.recorded) : root.transport.display
                font.family: "monospace"
                font.pixelSize: 22
                font.bold: true
                color: Theme.accent
            }
            Item {
                Layout.fillWidth: true
            }
            Caption {
                text: "电平"
            }
            Rectangle {
                implicitWidth: 145
                implicitHeight: 9
                radius: 3
                color: Theme.line
                Rectangle {
                    width: parent.width * Math.max(0, Math.min(1, 1 + Math.log10(Math.max(0.001, root.transport.level)) / 3))
                    height: parent.height
                    color: root.transport.level >= 1 ? Theme.danger : Theme.accent
                    radius: 3
                }
            }
            Caption {
                text: root.transport.level > 0 ? (20 * Math.log10(root.transport.level)).toFixed(1) + " dB" : "−∞ dB"
                Layout.preferredWidth: 64
            }
            Command {
                text: "批量 WAV…"
                enabled: root.ready && root.info.assets.length > 0
                onClicked: batchFolder.open()
            }
        }
    }
}
