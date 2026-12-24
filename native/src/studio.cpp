#include "studio.hpp"
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QGuiApplication>
#include <QJsonArray>
#include <QPermissions>
#include <QRegularExpression>
#include <QSettings>
#include <QtConcurrentRun>
#include <cmath>
#include <fang/files.hpp>
using namespace yue;
namespace {
template <class T> const T *get(const QList<T> &items, int index) {
  return index >= 0 && index < items.size() ? &items[index] : nullptr;
}
int index(int i, qsizetype count) {
  return count ? std::clamp(i, 0, int(count) - 1) : -1;
}
double bounded(QVariant v, double low, double high) {
  bool ok = false;
  double value = v.toDouble(&ok);
  ensure(ok && std::isfinite(value) && low <= high, "参数无效");
  return std::clamp(value, low, high);
}
QJsonObject preset(QString name) {
  if (name == "voice")
    return effects({{"eqEnabled", true},
                    {"lowDb", -4},
                    {"midDb", -2},
                    {"midFrequency", 340},
                    {"highDb", 2},
                    {"compressorEnabled", true},
                    {"thresholdDb", -20}});
  if (name == "room")
    return effects({{"reverbEnabled", true},
                    {"reverbMix", 22},
                    {"reverbDecaySeconds", 1.4}});
  return effects();
}
} // namespace
Studio::Studio(QObject *parent) : QObject(parent) {
  timer.setInterval(32);
  connect(&timer, &QTimer::timeout, this, &Studio::updateDevice);
  connect(&watcher, &QFutureWatcher<Result>::finished, this, [this] {
    auto result = watcher.future().takeResult();
    auto accept = std::move(apply);
    auto cancelled = cancel && cancel->load();
    cancel.reset();
    activity.clear();
    if (cancelled)
      emit notice("已取消");
    else if (!result.error.isEmpty())
      emit failed(result.error);
    else {
      auto message = result.message;
      try {
        if (accept)
          accept(std::move(result));
        if (!message.isEmpty())
          emit notice(message);
      } catch (const std::exception &e) {
        emit failed(QString::fromUtf8(e.what()));
      }
    }
    emit jobChanged();
  });
}
Studio::~Studio() {
  cancelJob();
  watcher.waitForFinished();
  device.stop();
}
void Studio::run(QString name,
                 std::function<void(Result &, const Cancel &)> work,
                 std::function<void(Result)> accept) {
  if (busy() || recording())
    return;
  stop();
  activity = name;
  apply = std::move(accept);
  cancel = std::make_shared<std::atomic_bool>(false);
  watcher.setFuture(QtConcurrent::run([job = std::move(work), token = cancel] {
    Result result;
    try {
      job(result, token);
    } catch (const std::exception &e) {
      result.error = QString::fromUtf8(e.what());
    }
    return result;
  }));
  emit jobChanged();
}
void Studio::cancelJob() {
  if (cancel)
    cancel->store(true);
}
const Asset *Studio::active() const {
  return get(state.project.assets, state.asset);
}
const Track *Studio::track() const {
  return get(state.project.tracks, state.track);
}
const Clip *Studio::clip() const {
  return track() ? get(track()->clips, state.clip) : nullptr;
}
const QList<Marker> &Studio::markers() const {
  return state.mix || !active() ? state.project.markers : active()->markers;
}
double Studio::duration() const {
  return state.mix  ? state.project.duration()
         : active() ? active()->duration()
                    : 0;
}
double Studio::extent() const {
  return state.mix  ? std::max(5., duration() * 1.08)
         : active() ? duration()
                    : 5.;
}
double Studio::visibleSeconds() const { return extent() / zoom; }
Range Studio::scope(bool selection) const {
  return selection && selected.length() > 0 ? selected : Range{0, duration()};
}
QVariantMap Studio::info() const {
  QVariantList assets, tracks, marks;
  for (auto &a : state.project.assets)
    assets.append(QVariantMap{{"name", a.name},
                              {"length", timecode(a.duration())},
                              {"rate", a.source->audio.rate},
                              {"channels", a.source->audio.channels}});
  for (auto &t : state.project.tracks)
    tracks.append(QVariantMap{{"name", t.name},
                              {"pan", t.pan},
                              {"gain", t.gain},
                              {"mute", t.mute},
                              {"solo", t.solo},
                              {"color", t.color},
                              {"count", t.clips.size()}});
  for (auto &m : markers())
    marks.append(QVariantMap{{"name", m.name}, {"time", m.time}});
  QVariantMap part;
  if (auto *c = clip()) {
    auto *a = state.project.find(c->asset);
    part = {{"name", c->label.isEmpty() && a ? a->name : c->label},
            {"start", c->start},
            {"length", c->length},
            {"offset", c->offset},
            {"fadeIn", c->fadeIn},
            {"fadeOut", c->fadeOut}};
  }
  auto settings =
      state.mix || !active() ? state.project.settings : active()->settings;
  return {{"name", state.project.name},
          {"path", path.toLocalFile()},
          {"assets", assets},
          {"tracks", tracks},
          {"markers", marks},
          {"settings", settings.toVariantMap()},
          {"meters", meters},
          {"canUndo", !past.isEmpty()},
          {"canRedo", !future.isEmpty()},
          {"canPaste", bool(clipboard)},
          {"asset", state.asset},
          {"mix", state.mix},
          {"track", state.track},
          {"selectedClip", state.clip},
          {"clip", part},
          {"armed", armed},
          {"length", duration()},
          {"projectLength", state.project.duration()},
          {"rate", active() ? active()->source->audio.rate : 48000u},
          {"channels", active() ? int(active()->source->audio.channels) : 0},
          {"assetName", active() ? active()->name : QString()},
          {"presets", QSettings().value("userEffects").toMap().keys()}};
}
QVariantMap Studio::transport() const {
  return {{"time", cursor},
          {"display", timecode(cursor)},
          {"start", selected.start},
          {"end", selected.end},
          {"selection", selected.length() > 0},
          {"begin", begin},
          {"span", visibleSeconds()},
          {"extent", extent()},
          {"zoom", zoom},
          {"level", double(level)},
          {"recorded", device.recording() ? double(take.samples.size()) /
                                                take.channels / take.rate
                                          : 0.}};
}
void Studio::resetView() {
  selected = {};
  cursor = begin = 0;
  zoom = 1;
  meters.clear();
  spectrum = {};
}
void Studio::notify() {
  state.asset = index(state.asset, state.project.assets.size());
  state.track = index(state.track, state.project.tracks.size());
  if (!clip())
    state.clip = -1;
  if (!get(state.project.tracks, armed))
    armed = -1;
  auto end = duration();
  selected.start = std::min(selected.start, end);
  selected.end = std::min(selected.end, end);
  cursor = std::clamp(cursor, 0., extent());
  begin = std::clamp(begin, 0., std::max(0., extent() - visibleSeconds()));
  emit changed();
  emit moved();
}
void Studio::commit(State next) {
  past.append(state);
  // Keep audio buffers shared across changes to markers, mixer and clips.
  // Limit the audio retained solely for undo after destructive edits.
  QSet<const Source *> seen;
  for (auto &a : std::as_const(next.project.assets))
    seen.insert(a.source.get());
  size_t retained = 0, samples = 0;
  for (auto &a : std::as_const(next.project.assets))
    samples += a.source->audio.samples.size();
  if (samples > 128u * 1024 * 1024) {
    past.removeLast();
    throw std::runtime_error("工程音频超过限制，请分段保存");
  }
  int first = int(past.size()) - 1;
  for (int i = first; i >= 0 && i >= past.size() - 64; i--) {
    for (auto &a : past.at(i).project.assets)
      if (!seen.contains(a.source.get())) {
        retained += a.source->audio.samples.size();
        seen.insert(a.source.get());
      }
    if (retained > 64u * 1024 * 1024)
      break;
    first = i;
  }
  if (first > 0)
    past.remove(0, first);
  future.clear();
  state = std::move(next);
  state.revision = nextRevision++;
  meters.clear();
  spectrum = {};
  notify();
}
void Studio::change(std::function<void(State &)> operation) {
  if (busy() || recording())
    return;
  try {
    stop();
    auto next = state;
    operation(next);
    commit(std::move(next));
  } catch (const std::exception &e) {
    emit failed(QString::fromUtf8(e.what()));
  }
}
void Studio::switchHistory(bool redo) {
  auto &list = redo ? future : past;
  if (list.isEmpty())
    return;
  stop();
  (redo ? past : future).append(state);
  state = list.takeLast();
  resetView();
  notify();
}
void Studio::install(Project p, QUrl file) {
  stop();
  past.clear();
  future.clear();
  path = file;
  armed = -1;
  state = {};
  state.project = std::move(p);
  state.mix = state.project.duration() > 0;
  state.revision = saved = nextRevision++;
  resetView();
  notify();
}
void Studio::files(QList<QUrl> urls) {
  if (urls.isEmpty())
    return;
  if (busy() || recording()) {
    emit failed("请等当前操作结束后再打开文件");
    return;
  }
  int projects = 0;
  for (auto &url : urls)
    if (QFileInfo(url.toLocalFile()).suffix().toLower() == "yue")
      ++projects;
  if (projects) {
    if (urls.size() != 1) {
      emit failed("请单独打开一个工程，再添加素材");
      return;
    }
    auto file = urls.first();
    run(
        "正在打开工程",
        [=](Result &r, const Cancel &token) {
          r.project = parseProject(
              fang::read(file, {"yue"}, 768ll * 1024 * 1024), token);
        },
        [=, this](Result r) { install(std::move(r.project), file); });
  } else {
    run(
        "正在导入音频",
        [urls](Result &r, const Cancel &token) {
          size_t count = 0;
          for (auto &url : urls) {
            checkCancelled(token);
            auto a = openAudio(url);
            count += a.source->audio.samples.size();
            ensure(count <= 128u * 1024 * 1024, "本次导入音频超过限制");
            r.project.assets.append(std::move(a));
          }
          r.message = QString("已导入 %1 份音频").arg(urls.size());
        },
        [this](Result r) {
          auto next = state;
          next.asset = int(next.project.assets.size());
          next.mix = false;
          next.project.assets += r.project.assets;
          resetView();
          commit(std::move(next));
        });
  }
}
void Studio::save(QUrl file) {
  if (file.isEmpty())
    file = path;
  if (file.isEmpty()) {
    emit failed("请选择工程保存路径");
    return;
  }
  run(
      "正在保存工程",
      [file, p = state.project](Result &r, const Cancel &token) {
        saveProject(file, p, token);
        r.message = "工程已保存";
      },
      [this, file](Result) {
        path = file;
        saved = state.revision;
        emit changed();
        emit savedProject();
      });
}
void Studio::mode(bool mix, int asset) {
  if (busy() || recording())
    return;
  stop();
  if (asset >= 0 && asset < state.project.assets.size())
    state.asset = asset;
  state.mix = mix;
  resetView();
  notify();
}
void Studio::seek(double time) {
  if (!std::isfinite(time) || busy() || recording())
    return;
  if (playing())
    stop();
  cursor = std::clamp(time, 0., state.mix ? extent() : duration());
  if (cursor < begin || cursor > begin + visibleSeconds())
    scroll(cursor - visibleSeconds() * .35);
  emit moved();
}
void Studio::select(double first, double last) {
  if (busy() || recording() || !std::isfinite(first) || !std::isfinite(last))
    return;
  auto end = duration();
  if (first > last)
    std::swap(first, last);
  selected = {std::clamp(first, 0., end), std::clamp(last, 0., end)};
  if (first == last)
    selected = {};
  seek(first);
}
void Studio::scroll(double pos) {
  if (std::isfinite(pos))
    begin = std::clamp(pos, 0., std::max(0., extent() - visibleSeconds()));
  emit moved();
}
void Studio::scale(int amount, double center) {
  if (!duration())
    return;
  double old = visibleSeconds();
  if (center < 0 || !std::isfinite(center))
    center = cursor;
  double anchor = std::clamp((center - begin) / old, 0., 1.);
  double maxZoom = std::max(1., extent() * (state.mix ? 100 : 2000));
  if (!amount) {
    bool hasRange = selected.length() > 0;
    zoom = hasRange ? std::clamp(extent() / selected.length(), 1., maxZoom) : 1;
    scroll(hasRange ? selected.start : 0);
  } else {
    zoom = std::clamp(zoom * std::pow(1.6, amount), 1., maxZoom);
    scroll(center - visibleSeconds() * anchor);
  }
}
void Studio::choose(int trackNo, int clipNo) {
  if (busy() || recording() || !get(state.project.tracks, trackNo))
    return;
  state.track = trackNo;
  state.clip = clipNo;
  notify();
}
void Studio::moveClip(int from, int i, int to, double time) {
  if (!std::isfinite(time) || !get(state.project.tracks, from) ||
      !get(state.project.tracks, to) ||
      !get(state.project.tracks[from].clips, i))
    return;
  change([&](State &s) {
    auto start =
        std::clamp(snap ? std::round(time * 10) / 10 : time, 0., 604800.);
    if (from == to) {
      s.project.tracks[from].clips[i].start = start;
      s.clip = i;
    } else {
      auto c = s.project.tracks[from].clips.takeAt(i);
      c.start = start;
      auto &dst = s.project.tracks[to].clips;
      dst.append(c);
      s.clip = int(dst.size() - 1);
    }
    s.track = to;
  });
}
void Studio::updateTrack(int n, QString key, QVariant v) {
  if (!get(state.project.tracks, n))
    return;
  change([&](State &s) {
    auto &t = s.project.tracks[n];
    if (key == "pan")
      t.pan = bounded(v, -1, 1);
    else if (key == "gain")
      t.gain = bounded(v, -60, 12);
    else if (key == "mute")
      t.mute = v.toBool();
    else if (key == "solo")
      t.solo = v.toBool();
    else if (key == "name" && !v.toString().trimmed().isEmpty())
      t.name = v.toString().trimmed();
    else
      throw std::runtime_error("轨道参数无效");
  });
}
void Studio::updateClip(QString key, QVariant v) {
  if (!clip())
    return;
  change([&](State &s) {
    auto &c = s.project.tracks[s.track].clips[s.clip];
    auto *a = s.project.find(c.asset);
    ensure(a, "找不到片段素材");
    auto min = 1. / a->source->audio.rate;
    if (key == "start")
      c.start = bounded(v, 0, 604800);
    if (key == "offset")
      c.offset = bounded(v, 0, a->duration() - min);
    if (key == "length")
      c.length = bounded(v, min, a->duration() - c.offset);
    if (key == "name")
      c.label = v.toString();
    c.length = std::min(c.length, a->duration() - c.offset);
    if (key == "fadeIn")
      c.fadeIn = bounded(v, 0, c.length);
    if (key == "fadeOut")
      c.fadeOut = bounded(v, 0, c.length);
    c.fadeIn = std::min(c.fadeIn, c.length);
    c.fadeOut = std::min(c.fadeOut, c.length);
  });
}
void Studio::marker(int n, QString text) {
  if (!state.mix && !active())
    return;
  change([&](State &s) {
    auto &m = s.mix ? s.project.markers : s.project.assets[s.asset].markers;
    if (n == -1) {
      m.append(Marker{
          id(), text.isEmpty() ? QString("标记 %1").arg(m.size() + 1) : text,
          cursor});
      std::stable_sort(m.begin(), m.end(),
                       [](auto &a, auto &b) { return a.time < b.time; });
    } else if (get(m, n)) {
      if (text.isEmpty())
        m.removeAt(n);
      else
        m[n].name = text;
    }
  });
}
void Studio::action(QString op, QVariant v) {
  if (busy() || recording())
    return;
  if (op == "new") {
    install(newProject(), {});
    return;
  }
  if (op == "undo" || op == "redo") {
    switchHistory(op == "redo");
    return;
  }
  if (op == "name") {
    if (!v.toString().trimmed().isEmpty())
      change([&](State &s) { s.project.name = v.toString().trimmed(); });
    return;
  }
  if (op == "all") {
    select(0, duration());
    return;
  }
  if (op == "none") {
    select(cursor, cursor);
    return;
  }
  if (op == "fit") {
    zoom = 1;
    scroll(0);
    return;
  }
  if (op == "spectrum") {
    if (!active() || state.mix)
      return;
    if (!spectrum.isNull()) {
      spectrum = {};
      emit changed();
      return;
    }
    run(
        "正在生成频谱",
        [a = *active()](Result &r, const Cancel &c) {
          r.image =
              spectrogram(a.source->audio, {0, a.duration()}, {1600, 384}, c);
        },
        [this](Result r) {
          spectrum = r.image;
          emit changed();
        });
    return;
  }
  if (op == "play" || op == "audition") {
    if (playing()) {
      stop();
      return;
    }
    auto range = scope(true);
    if (clip() && state.mix && op == "audition")
      range = {clip()->start, clip()->end()};
    else if (!loop && cursor >= range.start && cursor < range.end)
      range.start = cursor;
    if (range.length() > 0)
      prepare("play", state.mix ? -1 : state.asset, range, {}, 48000, 2, 0, 0);
    return;
  }
  if (op == "track") {
    change([&](State &s) {
      s.track = int(s.project.tracks.size());
      s.clip = -1;
      s.project.tracks.append(newTrack(s.track));
      s.mix = true;
      resetView();
    });
    return;
  }
  if (op == "arm" && track()) {
    armed = armed == state.track ? -1 : state.track;
    emit changed();
    return;
  }
  if (op == "add") {
    auto n = v.isValid() ? v.toInt() : state.asset;
    auto *a = get(state.project.assets, n);
    if (!a)
      return;
    change([&](State &s) {
      if (!s.mix)
        resetView();
      if (!get(s.project.tracks, s.track)) {
        s.track = int(s.project.tracks.size());
        s.project.tracks.append(newTrack(s.track));
      }
      auto &parts = s.project.tracks[s.track].clips;
      s.clip = int(parts.size());
      parts.append(Clip{id(),
                        a->id,
                        {},
                        snap ? std::round(cursor * 10) / 10 : cursor,
                        0,
                        a->duration()});
      s.asset = n;
      s.mix = true;
    });
    return;
  }
  if (state.mix) {
    if (op == "deleteTrack" && track()) {
      change([&](State &s) {
        ensure(s.project.tracks.size() > 1, "请至少保留一条轨道");
        s.project.tracks.removeAt(s.track);
        s.clip = -1;
        armed = -1;
      });
    } else if (clip() && (op == "cut" || op == "delete" || op == "crossfade" ||
                          op == "split" || op == "duplicate")) {
      change([&](State &s) {
        auto &t = s.project.tracks[s.track];
        if (op == "crossfade")
          crossfade(t, s.clip);
        else if (op == "duplicate") {
          auto c = t.clips[s.clip];
          c.id = id();
          c.start = c.end();
          s.clip = int(t.clips.size());
          t.clips.append(c);
        } else if (op == "split") {
          auto &left = t.clips[s.clip];
          ensure(cursor > left.start && cursor < left.end(),
                 "请将播放头移到片段内部");
          auto right = left;
          right.id = id();
          right.start = cursor;
          right.offset += cursor - left.start;
          right.length = left.end() - cursor;
          right.fadeIn = 0;
          right.fadeOut = std::min(right.fadeOut, right.length);
          left.length = cursor - left.start;
          left.fadeOut = 0;
          left.fadeIn = std::min(left.fadeIn, left.length);
          t.clips.insert(++s.clip, right);
        } else {
          t.clips.removeAt(s.clip);
          s.clip = -1;
        }
      });
    }
    return;
  }
  if (!active() || !QStringList{"cut", "delete", "copy", "paste", "trim",
                                "fadeIn", "fadeOut", "silence", "reverse"}
                        .contains(op))
    return;
  if (op != "paste" && !selected.length()) {
    emit failed("请先在波形上拖选区间");
    return;
  }
  auto zone = selected.length() ? selected : Range{cursor, cursor};
  auto source = state.asset;
  run(
      "正在编辑波形",
      [p = state.project, op, zone, source,
       buffer = clipboard](Result &r, const Cancel &token) mutable {
        auto a = p.assets.at(source);
        if (op == "cut" || op == "copy")
          r.audio = slice(a.source->audio, zone);
        if (op == "copy") {
          r.message = "已复制选区";
          return;
        }
        edit(a, zone, op == "delete" ? "cut" : op, buffer.get());
        checkCancelled(token);
        p.replace(source, std::move(a));
        r.project = std::move(p);
      },
      [this, op, zone](Result r) {
        if (!r.audio.samples.empty())
          clipboard = std::make_shared<Audio>(std::move(r.audio));
        if (op == "copy") {
          emit changed();
          return;
        }
        auto next = state;
        next.project = std::move(r.project);
        if (op == "trim")
          resetView();
        else if (op == "delete" || op == "cut" || op == "paste") {
          selected = {};
          cursor = zone.start;
        }
        commit(std::move(next));
      });
}
void Studio::effect(QString key, QVariant value) {
  if (!state.mix && !active())
    return;
  if (key == "savePreset") {
    auto name = value.toString().trimmed();
    if (name.isEmpty())
      return;
    auto presets = QSettings().value("userEffects").toMap();
    presets.insert(name,
                   (state.mix ? state.project.settings : active()->settings)
                       .toVariantMap());
    QSettings().setValue("userEffects", presets);
    emit changed();
    return;
  }
  change([&](State &s) {
    auto &cfg = s.mix ? s.project.settings : s.project.assets[s.asset].settings;
    if (key == "preset") {
      auto env = cfg["envelope"].toArray();
      cfg = preset(value.toString());
      if (value != "reset")
        cfg["envelope"] = env;
    } else if (key == "stored") {
      cfg = QJsonObject::fromVariantMap(QSettings()
                                            .value("userEffects")
                                            .toMap()
                                            .value(value.toString())
                                            .toMap());
    } else if (key == "point" || key == "removePoint") {
      auto points = cfg["envelope"].toArray();
      if (key == "point")
        points.append(
            QJsonObject{{"time", cursor}, {"gainDb", bounded(value, -60, 12)}});
      else if (value.toInt() >= 0 && value.toInt() < points.size())
        points.removeAt(value.toInt());
      cfg["envelope"] = points;
    } else if (cfg.contains(key))
      cfg[key] = QJsonValue::fromVariant(value);
    cfg = effects(cfg);
  });
}
void Studio::fix(QString type, double amount, double low, double high) {
  if (state.mix || !active())
    return;
  auto zone = scope(true);
  run(
      "正在修复音频",
      [p = state.project, i = state.asset, type, amount, low, high,
       zone](Result &r, const Cancel &token) mutable {
        auto a = p.assets.at(i);
        auto audio = a.source->audio;
        repair(audio, zone, type, amount, low, high, token);
        checkCancelled(token);
        a.source = std::make_shared<Source>(std::move(audio));
        p.replace(i, a);
        r.project = std::move(p);
        r.message = "已应用修复，可撤销";
      },
      [this](Result r) {
        auto next = state;
        next.project = std::move(r.project);
        commit(std::move(next));
      });
}
void Studio::publish(QString type, int scopeId, QUrl file, int rate,
                     int channels, int bitrate, double target) {
  auto source = scopeId == 0   ? -1
                : scopeId == 1 ? state.asset
                : state.mix    ? -1
                               : state.asset;
  if ((scopeId == 1 || (!state.mix && scopeId == 2)) && !active()) {
    emit failed("请选择要导出的素材");
    return;
  }
  auto range = scopeId == 2 ? selected
                            : Range{0, source < 0 ? state.project.duration()
                                                  : active()->duration()};
  if (range.length() <= 0) {
    emit failed("选定的内容为空");
    return;
  }
  if (rate < 7350 || rate > 384000 || channels < 1 || channels > 2 ||
      bitrate < 48 || bitrate > 320) {
    emit failed("输出参数无效");
    return;
  }
  prepare(type, source, range, file, uint32_t(rate), uint16_t(channels),
          unsigned(bitrate), target);
}
void Studio::prepare(QString type, int source, Range zone, QUrl file,
                     uint32_t rate, uint16_t channels, unsigned bitrate,
                     double target) {
  run(
      type == "save"   ? "正在混缩并导出"
      : type == "play" ? "正在准备试听"
                       : "正在分析响度",
      [p = state.project, type, source, zone, file, rate, channels, bitrate,
       target](Result &r, const Cancel &token) mutable {
        auto audio = render(p, source, zone, rate, channels, token);
        checkCancelled(token);
        if (type == "play") {
          r.audio = std::move(audio);
          return;
        }
        if (type == "save") {
          saveAudio(file, audio, bitrate, token);
          r.message = "已导出 " + file.fileName();
          return;
        }
        auto result = measure(audio, token);
        const auto name =
            source < 0 ? QString("工程") : p.assets.at(source).name;
        if (type == "match") {
          auto &s = source < 0 ? p.settings : p.assets[source].settings;
          auto old = s["outputDb"].toDouble();
          double level = matchedOutput(result, target, old);
          s["outputDb"] = level;
          r.project = std::move(p);
          r.message = QString("已调整输出增益至 %1 dB，真峰值上限 −1 dBTP")
                          .arg(level, 0, 'f', 1);
          auto adjust = level - old;
          result.integrated += adjust;
          result.peak += adjust;
          result.rms += adjust;
          result.truePeak += adjust;
          result.momentary += adjust;
        }
        r.report = result.values();
        r.report["source"] = name;
      },
      [this, type, zone](Result r) {
        if (type == "play") {
          play(std::move(r.audio), zone.start);
          return;
        }
        if (type == "match") {
          auto next = state;
          next.project = std::move(r.project);
          commit(std::move(next));
        }
        if (!r.report.isEmpty()) {
          meters = r.report;
          emit changed();
        }
      });
}
void Studio::batch(QUrl folder) {
  if (state.project.assets.isEmpty())
    return;
  run("正在批量输出 WAV",
      [folder, p = state.project](Result &r, const Cancel &token) {
        ensure(folder.isLocalFile() && QFileInfo(folder.toLocalFile()).isDir(),
               "请选择本地目录");
        QDir dir(folder.toLocalFile());
        int n = 0;
        for (auto &a : p.assets) {
          checkCancelled(token);
          QString name = QFileInfo(a.name).completeBaseName();
          name.replace(QRegularExpression("[^\\p{L}\\p{N} _.-]"), "_");
          if (name.isEmpty())
            name = "音频";
          auto file = dir.filePath(name + ".wav");
          for (int i = 2; QFileInfo::exists(file); i++)
            file = dir.filePath(name + QString("-%1.wav").arg(i));
          auto data = a.source->audio;
          process(data, a.settings, 0, true, token);
          saveAudio(QUrl::fromLocalFile(file), data, 192, token);
          n++;
        }
        r.message = QString("已导出 %1 份 WAV").arg(n);
      });
}
void Studio::play(Audio audio, double first) {
  ensure(!audio.samples.empty(), "没有可播放的采样");
  playLength = double(audio.frames()) / audio.rate;
  origin = cursor = first;
  monitorLoop = loop;
  device.play(std::move(audio), monitorLoop);
  output = true;
  heartbeat.restart();
  lastCount = 0;
  timer.start();
  emit moved();
}
void Studio::record() {
  if (recording()) {
    stop();
    return;
  }
  if (busy())
    return;
  stop();
#if defined(Q_OS_MACOS)
  QMicrophonePermission mic;
  switch (qApp->checkPermission(mic)) {
  case Qt::PermissionStatus::Undetermined:
    requesting = true;
    emit jobChanged();
    qApp->requestPermission(mic, this, [this](const QPermission &p) {
      requesting = false;
      emit jobChanged();
      if (p.status() == Qt::PermissionStatus::Granted)
        startCapture();
      else
        emit failed("未获麦克风授权，可在系统设置中允许录音");
    });
    return;
  case Qt::PermissionStatus::Denied:
    emit failed("麦克风权限已关闭，请在系统设置中允许录音");
    return;
  default:
    break;
  }
#endif
  startCapture();
}
void Studio::startCapture() {
  try {
    available = 128u * 1024 * 1024;
    for (auto &a : std::as_const(state.project.assets))
      available -= a.source->audio.samples.size();
    ensure(available > 0, "请先腾出录音空间或新建工程");
    device.record();
    origin = cursor;
    take = {device.rate(), device.channels(), {}};
    heartbeat.restart();
    lastCount = 0;
    timer.start();
    emit moved();
  } catch (const std::exception &e) {
    emit failed("无法启动录音，请检查输入设备。" + QString::fromUtf8(e.what()));
  }
}
void Studio::drain() {
  auto block = device.drain();
  ensure(take.samples.size() + block.samples.size() <= available,
         "录音达到长度限制，已保留录到的部分");
  take.samples.insert(take.samples.end(), block.samples.begin(),
                      block.samples.end());
}
void Studio::appendTake(Audio recorded) {
  if (recorded.samples.empty()) {
    emit notice("没有收到录音数据");
    return;
  }
  auto name =
      QDateTime::currentDateTime().toString("'录音 'yyyyMMdd-HHmmss'.wav'");
  auto next = state;
  auto a = newAsset(name, std::move(recorded));
  next.asset = int(next.project.assets.size());
  next.project.assets.append(a);
  if (next.mix && get(next.project.tracks, armed)) {
    auto &clips = next.project.tracks[armed].clips;
    next.track = armed;
    next.clip = int(clips.size());
    clips.append(Clip{id(), a.id, {}, origin, 0, a.duration()});
    cursor = origin + a.duration();
  } else {
    next.mix = false;
    resetView();
  }
  commit(std::move(next));
  emit notice("已录制 " + timecode(a.duration()));
}
void Studio::stop() {
  if (!recording() && !playing())
    return;
  bool capture = recording();
  timer.stop();
  QString error;
  if (capture)
    try {
      drain();
    } catch (const std::exception &e) {
      error = QString::fromUtf8(e.what());
    }
  device.stop();
  level = 0;
  output = false;
  if (capture)
    try {
      appendTake(std::move(take));
    } catch (const std::exception &e) {
      error = QString::fromUtf8(e.what());
    }
  if (!error.isEmpty())
    emit failed(error);
  emit moved();
}
void Studio::updateDevice() {
  bool lost = device.failed();
  if (recording()) {
    try {
      drain();
    } catch (const std::exception &) {
      stop();
      emit failed("录音已到工程限制");
      return;
    }
  }
  auto frames = device.frames();
  if (frames != lastCount) {
    heartbeat.restart();
    lastCount = frames;
  } else if (heartbeat.elapsed() > 3000)
    lost = true;
  if (lost) {
    stop();
    emit failed("音频设备没有响应，请检查连接");
    return;
  }
  level = device.peak();
  if (output) {
    auto t = double(frames) / device.rate();
    cursor = origin + (monitorLoop ? std::fmod(t, playLength) : t);
    if (cursor > begin + visibleSeconds() || cursor < begin)
      scroll(cursor);
    if (!device.active()) {
      stop();
      return;
    }
  }
  emit moved();
}
