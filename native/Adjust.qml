import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import Baigong.Fang

ColumnLayout {
    id: control
    property string label
    property real current
    property real from: -12
    property real to: 12
    property real increment: 0.5
    property string unit: " dB"
    property int precision: increment < 0.1 ? 2 : increment < 1 ? 1 : 0
    signal commit(real n)
    spacing: 0
    Layout.fillWidth: true
    RowLayout {
        Layout.fillWidth: true
        Label {
            text: control.label
            font.pixelSize: 12
            Layout.fillWidth: true
        }
        Field {
            implicitWidth: 76
            implicitHeight: 26
            font.pixelSize: 12
            horizontalAlignment: Text.AlignRight
            inputMethodHints: Qt.ImhFormattedNumbersOnly
            Accessible.name: control.label
            text: Number(control.current).toFixed(control.precision)
            onEditingFinished: {
                const v = Number(text);
                if (isFinite(v) && v !== control.current)
                    control.commit(Math.min(control.to, Math.max(control.from, v)));
                text = Qt.binding(() => Number(control.current).toFixed(control.precision));
            }
        }
        Caption {
            text: control.unit
            visible: text.length > 0
        }
    }
    Slider {
        id: scale
        Layout.fillWidth: true
        implicitHeight: 23
        from: control.from
        to: control.to
        stepSize: control.increment
        value: control.current
        Accessible.name: control.label
        onPressedChanged: if (!pressed && Math.abs(value - control.current) > 0.000001)
            control.commit(value)
        onMoved: if (!pressed)
            control.commit(value)
        ToolTip.visible: pressed
        ToolTip.text: value.toFixed(control.precision) + control.unit
    }
}
