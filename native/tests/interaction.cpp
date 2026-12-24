#include "waveview.hpp"
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QTemporaryDir>
#include <QtTest>
using namespace yue;
class Interaction : public QObject {
  Q_OBJECT
private slots:
  void initTestCase() {
    QQuickStyle::setStyle("Basic");
    QStandardPaths::setTestModeEnabled(true);
    QCoreApplication::setOrganizationName("BaiGongTest");
    qmlRegisterUncreatableType<Studio>("Baigong.Yue", 1, 0, "Studio",
                                       "use backend");
    qmlRegisterType<WaveView>("Baigong.Yue", 1, 0, "WaveView");
  }
  void gestures() {
    QTemporaryDir dir;
    Studio studio;
    QSignalSpy failures(&studio, &Studio::failed);
    QQmlApplicationEngine engine;
    bool warning = false;
    connect(&engine, &QQmlEngine::warnings, &engine,
            [&](auto &) { warning = true; });
    engine.addImportPath(FANG_IMPORT_DIR);
    engine.rootContext()->setContextProperty("backend", &studio);
    engine.load(QUrl::fromLocalFile(QFINDTESTDATA("../Main.qml")));
    QVERIFY(!engine.rootObjects().isEmpty());
    auto window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
    QVERIFY(window);
    auto wave = window->findChild<WaveView *>("wave");
    QVERIFY(wave);
    auto capture = [&](QString name) {
      QTest::qWait(90);
      if (!qEnvironmentVariableIsEmpty("YUE_VERIFY_DIR")) {
        QVERIFY(window->grabWindow().save(
            qEnvironmentVariable("YUE_VERIFY_DIR") + "/" + name + ".png"));
      }
    };
    auto drag = [&](QPointF a, QPointF b) {
      auto from = wave->mapToScene(a).toPoint(),
           to = wave->mapToScene(b).toPoint();
      QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, from);
      QTest::mouseMove(window, (from + to) / 2, 20);
      QTest::mouseMove(window, to, 20);
      QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, to);
      QCoreApplication::processEvents();
    };
    Audio a{48000, 1, std::vector<float>(96000)};
    for (size_t i = 0; i < a.samples.size(); i++)
      a.samples[i] = float(int(i % 557) - 278) / 512;
    auto wav = QUrl::fromLocalFile(dir.filePath("原始输入.wav"));
    saveAudio(wav, a, 192);
    studio.files({wav});
    QTRY_VERIFY(!studio.busy());
    QCOMPARE(studio.duration(), 2.);
    QTest::qWait(80);
    QVERIFY(wave->width() > 400);
    drag({.15 * wave->width(), 100}, {.65 * wave->width(), 156});
    QVERIFY(studio.transport()["selection"].toBool());
    QVERIFY(std::abs(studio.transport()["start"].toDouble() - .3) < .005);
    studio.scale(0);
    QVERIFY(std::abs(studio.transport()["span"].toDouble() - 1) < .01);
    studio.action("cut");
    QTRY_VERIFY(!studio.busy());
    QVERIFY(std::abs(studio.duration() - 1) < .01);
    studio.action("paste");
    QTRY_VERIFY(!studio.busy());
    QCOMPARE(studio.project().assets[0].source->audio.samples, a.samples);
    studio.action("undo");
    QVERIFY(std::abs(studio.duration() - 1) < .01);
    studio.action("redo");
    QCOMPARE(studio.duration(), 2.);
    studio.action("spectrum");
    QTRY_VERIFY(!studio.busy());
    QVERIFY(studio.spectrumVisible());
    studio.action("spectrum");
    studio.action("add", 0);
    studio.action("arm");
    studio.seek(1.);
    studio.appendTake(a);
    QCOMPARE(studio.project().tracks.first().clips.size(), 2);
    studio.updateClip("start", 1.);
    studio.action("crossfade");
    QCOMPARE(studio.project().tracks[0].clips[0].fadeOut, 1.);
    QTest::qWait(100);
    double w = wave->width() - 104;
    double h = (wave->height() - 32) / 2;
    drag({104 + w * .1, 32 + h * .5}, {104 + w * .3, 32 + h * 1.5});
    QCOMPARE(studio.project().tracks[1].clips.size(), 1);
    QCOMPARE(studio.project().tracks[1].clips[0].start, 1.);
    studio.updateTrack(1, "pan", .5);
    studio.updateTrack(1, "gain", -3.);
    studio.effect("preset", "voice");
    studio.marker(-1, "段落");
    capture("yue-mix");
    auto popup = window->findChild<QObject *>("publishDialog");
    QVERIFY(popup);
    QVERIFY(QMetaObject::invokeMethod(popup, "open"));
    capture("yue-publish");
    QVERIFY(QMetaObject::invokeMethod(popup, "close"));
    auto file = QUrl::fromLocalFile(dir.filePath("返读.yue"));
    studio.save(file);
    QTRY_VERIFY(!studio.busy());
    QVERIFY(!studio.modified());
    studio.publish("analyze", 0, {}, 48000, 2, 192);
    QTRY_VERIFY(!studio.busy());
    QVERIFY(studio.info()["meters"].toMap().contains("lufs"));
    auto m4a = QUrl::fromLocalFile(dir.filePath("混缩.m4a"));
    studio.publish("save", 0, m4a, 48000, 2, 192);
    QTRY_VERIFY_WITH_TIMEOUT(!studio.busy(), 15000);
    QCOMPARE(openAudio(m4a).source->audio.frames(), size_t(144480));
    studio.batch(QUrl::fromLocalFile(dir.path()));
    QTRY_VERIFY(!studio.busy());
    QVERIFY(QFileInfo::exists(dir.filePath("原始输入-2.wav")));
    studio.action("new");
    studio.files({file});
    QTRY_VERIFY(!studio.busy());
    QCOMPARE(studio.project().tracks[1].clips[0].start, 1.);
    QCOMPARE(studio.project().markers.first().name, "段落");
    QCOMPARE(failures.count(), 0);
    studio.files({QUrl::fromLocalFile(dir.filePath("缺失.yue"))});
    QTRY_VERIFY(!studio.busy());
    QCOMPARE(failures.count(), 1);
    QCOMPARE(studio.project().assets.size(), 2);
    QVERIFY(!warning);
  }
};
QTEST_MAIN(Interaction)
#include "interaction.moc"
