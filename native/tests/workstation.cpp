#include "dsp.hpp"
#include <QJsonArray>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QtTest>
#include <ye/mp4.hpp>
using namespace yue;
namespace {
Audio fixture(unsigned n = 4800) {
  Audio a{48000, 1, std::vector<float>(n)};
  for (unsigned i = 0; i < n; i++)
    a.samples[i] = i % 997 == 5 ? .4375f : (int((i * 37) % 113) - 56) / 1024.f;
  return a;
}
QByteArray read(QString path) {
  QFile f(path);
  if (!f.open(QIODevice::ReadOnly))
    return {};
  return f.readAll();
}
const QString verification = qEnvironmentVariable("YUE_VERIFY_DIR");
} // namespace
class Workstation : public QObject {
  Q_OBJECT
private slots:
  void project() {
    auto bytes = read(QFINDTESTDATA("v1.yue"));
    QVERIFY(!bytes.isEmpty());
    auto p = parseProject(bytes);
    QCOMPARE(p.name, "对白备份");
    QCOMPARE(p.tracks.size(), 2);
    QCOMPARE(p.tracks.first().clips.first().label, "第一句");
    QCOMPARE(p.assets[0].source->audio.samples[11], 1.f / 7.f);
    auto copy = serialize(p);
    auto restored = parseProject(copy);
    QCOMPARE(restored.assets[0].source->audio.samples,
             p.assets[0].source->audio.samples);
    if (!verification.isEmpty())
      saveProject(QUrl::fromLocalFile(verification + "/native.yue"), p);
    QTemporaryDir dir;
    auto path = dir.filePath("中文.yue");
    auto url = QUrl::fromLocalFile(path);
    saveProject(url, p);
    auto before = read(path);
    p.assets[0].markers[0].name = "覆盖";
    QVERIFY_THROWS_EXCEPTION(
        std::runtime_error,
        saveProject(url, p, std::make_shared<std::atomic_bool>(true)));
    QCOMPARE(read(path), before);
    saveProject(url, p);
    QCOMPARE(read(path + ".bak"), before);
    QCOMPARE(parseProject(read(path)).assets.first().markers[0].name, "覆盖");
    auto bad = QJsonDocument::fromJson(copy).object();
    bad["assets"] = QJsonArray{};
    QVERIFY_THROWS_EXCEPTION(std::runtime_error,
                             parseProject(QJsonDocument(bad).toJson()));
    QVERIFY_THROWS_EXCEPTION(std::runtime_error, parseProject("{}"));
  }
  void editHistory() {
    auto p = newProject();
    auto a = newAsset("片段", fixture());
    a.markers = {{id(), "A", .005}, {id(), "B", .025}, {id(), "C", .08}};
    a.settings["envelope"] =
        QJsonArray{QJsonObject{{"time", .08}, {"gainDb", -8}}};
    p.assets.append(a);
    p.tracks[0].clips = {{id(), a.id, {}, 0, 0, .1, .08, .04},
                         {id(), a.id, {}, .1, .09, .01, 0, 0}};
    auto original = p;
    auto part = slice(a.source->audio, {.01, .055});
    edit(a, {.01, .055}, "cut");
    p.replace(0, a);
    QCOMPARE(original.assets[0].source->audio.frames(), size_t(4800));
    QCOMPARE(p.assets[0].source->audio.frames(), size_t(2640));
    QCOMPARE(a.markers.size(), 2);
    QCOMPARE(a.markers[1].time, .035);
    QCOMPARE(
        a.settings["envelope"].toArray().first().toObject()["time"].toDouble(),
        .035);
    QCOMPARE(p.tracks.first().clips.size(), 1);
    QCOMPARE(p.tracks.first().clips[0].fadeIn, .055);
    edit(a, {.01, .01}, "paste", &part);
    QCOMPARE(a.source->audio.samples,
             original.assets.first().source->audio.samples);
    QCOMPARE(a.markers[1].time, .08);
    edit(a, {0, .05}, "fadeIn");
    QCOMPARE(a.source->audio.samples[0], 0.f);
    edit(a, {.01, .07}, "trim");
    QCOMPARE(a.source->audio.frames(), size_t(2880));
    QVERIFY_THROWS_EXCEPTION(std::runtime_error, edit(a, {0, .06}, "cut"));
  }
  void editingAndMixing() {
    auto p = newProject();
    auto asset = newAsset("一", fixture());
    p.assets.append(asset);
    auto &track = p.tracks[0];
    track.pan = -1;
    track.clips = {{id(), asset.id, {}, 0, 0, .1, 0, 0},
                   {id(), asset.id, {}, .08, 0, .1, 0, 0}};
    crossfade(track, 0);
    QCOMPARE(track.clips[0].fadeOut, .02);
    QCOMPARE(track.clips[1].fadeIn, .02);
    auto mix = render(p, -1, {0, .18}, 48000, 2);
    QCOMPARE(mix.frames(), size_t(8640));
    QCOMPARE(mix.samples[0], asset.source->audio.samples[0]);
    QCOMPARE(mix.samples[1], 0.f);
    p.tracks[1].solo = true;
    auto muted = render(p, -1, {0, .1}, 48000, 2);
    QVERIFY(std::all_of(muted.samples.begin(), muted.samples.end(),
                        [](float v) { return v == 0.f; }));
    p.tracks[1].mute = true;
    auto unmuted = render(p, -1, {0, .18}, 48000, 2);
    QCOMPARE(mix.samples, unmuted.samples);
    p.settings["eqEnabled"] = true;
    p.settings["compressorEnabled"] = true;
    p.settings["reverbEnabled"] = true;
    auto wet = render(p, -1, {0, .18}, 48000, 2);
    QCOMPARE(wet.frames(), size_t(8640 + 24480));
    QCOMPARE(wet.samples, render(p, -1, {0, .18}, 48000, 2).samples);
    QVERIFY(std::all_of(wet.samples.begin(), wet.samples.end(),
                        [](float x) { return std::isfinite(x); }));
    QVERIFY_THROWS_EXCEPTION(std::runtime_error,
                             render(p, -1, {0, .18}, 48000, 2,
                                    std::make_shared<std::atomic_bool>(true)));
  }
  void meters() {
    // Numeric expectations measured by the v1 TypeScript implementation.
    auto data = fixture(168000);
    auto m = measure(data);
    QCOMPARE(m.peak, -7.18043885283336);
    QCOMPARE(m.truePeak, -7.18043885283336);
    QCOMPARE(m.integrated, -26.037082352348186);
    QCOMPARE(m.rms, -29.18566204117704);
    QCOMPARE(m.momentary, -26.01080936576032);
    QVERIFY(std::abs(m.range - .004722492214003893) < 1e-9);
    QCOMPARE(matchedOutput(m, -16, 0), -1 - m.truePeak);
    auto silent = measure({48000, 1, std::vector<float>(480)});
    QVERIFY(silent.shortClip && !std::isfinite(silent.integrated));
    QVERIFY_THROWS_EXCEPTION(std::runtime_error, matchedOutput(silent, -16, 0));
  }
  void spectral() {
    auto data = fixture(168000);
    auto image = spectrogram(data, {0, 3.5}, {128, 64});
    QVERIFY(!image.isNull());
    for (QString op :
         {"denoise", "declick", "dehum50", "dehum60", "spectral"}) {
      auto test = data;
      repair(test, {.02, .88}, op, 15, 1000, 2500);
      QVERIFY(std::equal(test.samples.begin(), test.samples.begin() + 960,
                         data.samples.begin()));
      QVERIFY(std::equal(test.samples.begin() + 42240, test.samples.end(),
                         data.samples.begin() + 42240));
      QVERIFY(test.samples != data.samples);
      if (!verification.isEmpty() && op != "dehum60") {
        auto expected =
            read(verification + "/yue-" +
                 (op == "dehum50" ? QString("dehum") : op) + ".bin");
        QCOMPARE(expected.size(), qsizetype(test.samples.size() * 4));
        auto old = ye::decodePcm(
            {reinterpret_cast<const uint8_t *>(expected.constData()),
             size_t(expected.size())},
            ye::Pcm::F32);
        float delta = 0;
        for (size_t i = 0; i < old.size(); i++)
          delta = std::max(delta, std::abs(old[i] - test.samples[i]));
        qInfo() << op << "maximum absolute difference from v1" << delta;
        QVERIFY(delta < 1e-5);
      }
    }
  }
  void formats() {
    QTemporaryDir dir;
    auto a = fixture();
    for (QString ext : {"wav", "flac", "mp3", "m4a", "aac"}) {
      auto file = QUrl::fromLocalFile(dir.filePath("片段." + ext));
      saveAudio(file, a, 192);
      auto b = openAudio(file);
      auto &out = b.source->audio;
      QCOMPARE(out.frames(), ext == "aac" ? size_t(6144) : a.frames());
      QCOMPARE(out.rate, a.rate);
      if (ext == "wav" || ext == "flac")
        QCOMPARE(a.samples, out.samples);
      auto original = read(file.toLocalFile());
      auto invalid = a;
      invalid.samples.clear();
      QVERIFY_THROWS_EXCEPTION(std::runtime_error,
                               saveAudio(file, invalid, 192));
      QCOMPARE(read(file.toLocalFile()), original);
    }
  }
};
QTEST_GUILESS_MAIN(Workstation)
#include "workstation.moc"
