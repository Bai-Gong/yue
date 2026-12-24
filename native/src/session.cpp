#include "session.hpp"
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QUuid>
#include <charconv>
#include <cmath>
#include <fang/files.hpp>
#include <ye/aac.hpp>
#include <ye/flac.hpp>
#include <ye/mp3.hpp>
#include <ye/mp4.hpp>
namespace yue {
namespace {
constexpr size_t maxSamples = 128u * 1024 * 1024;
constexpr qsizetype maxProject = 768ll * 1024 * 1024;
const QStringList formats{"wav", "wave", "flac", "mp3", "aac", "m4a"};
double number(const QJsonObject &o, const QString &key, double low = 0,
              double high = 7 * 86400.) {
  double n = o[key].toDouble(NAN);
  ensure(std::isfinite(n) && n >= low && n <= high,
         "工程中的时间、音量或采样格式无效");
  return n;
}
QString uniqueId(const QJsonObject &o, QSet<QString> &seen) {
  auto s = o["id"].toString();
  ensure(!s.isEmpty() && !seen.contains(s), "工程对象编号缺失或重复");
  seen.insert(s);
  return s;
}
QJsonArray markers(const QList<Marker> &m) {
  QJsonArray a;
  for (auto &item : m)
    a.append(
        QJsonObject{{"id", item.id}, {"time", item.time}, {"name", item.name}});
  return a;
}
QList<Marker> parseMarkers(const QJsonValue &v) {
  ensure(v.isArray() || v.isUndefined(), "标记列表损坏");
  QSet<QString> ids;
  QList<Marker> result;
  for (auto item : v.toArray()) {
    auto o = item.toObject();
    result.append(
        Marker{uniqueId(o, ids), o["name"].toString(), number(o, "time")});
  }
  return result;
}
size_t frame(double time, const Audio &a) {
  ensure(std::isfinite(time), "时间位置无效");
  return size_t(std::clamp(std::round(time * a.rate), 0., double(a.frames())));
}
QByteArray compact(const QJsonObject &obj) {
  return QJsonDocument(obj).toJson(QJsonDocument::Compact);
}
} // namespace
QString id() { return QUuid::createUuid().toString(QUuid::WithoutBraces); }
QString timecode(double seconds) {
  auto ms = qRound64(std::max(0., seconds) * 1000);
  return QString("%1:%2.%3")
      .arg(ms / 60000, 2, 10, QChar('0'))
      .arg(ms / 1000 % 60, 2, 10, QChar('0'))
      .arg(ms % 1000, 3, 10, QChar('0'));
}
QJsonObject effects(QJsonObject o) {
  for (const auto key : {"eqEnabled", "compressorEnabled", "reverbEnabled"})
    o[key] = o.value(key).toBool();
  auto set = [&](const char *name, double fallback, double min, double max) {
    o[name] = std::clamp(o.value(name).toDouble(fallback), min, max);
  };
  for (const auto key : {"lowDb", "midDb", "highDb"})
    set(key, 0, -24, 24);
  set("midFrequency", 1500, 20, 20000);
  set("thresholdDb", -18, -100, 0);
  set("ratio", 3, 1, 20);
  set("attackMs", 10, 0, 1000);
  set("releaseMs", 180, 1, 3000);
  set("reverbMix", 12, 0, 100);
  set("reverbDecaySeconds", .5, .2, 3);
  set("outputDb", 0, -60, 36);
  QMap<double, double> points;
  for (auto v : o["envelope"].toArray()) {
    auto point = v.toObject();
    points.insert(number(point, "time"), number(point, "gainDb", -120, 60));
  }
  QJsonArray envelope;
  for (auto it = points.begin(); it != points.end(); ++it)
    envelope.append(QJsonObject{{"time", it.key()}, {"gainDb", it.value()}});
  o["envelope"] = envelope;
  return o;
}
Source::Source(Audio data) : audio(std::move(data)) {
  ensure(audio.frames() > 0 && audio.samples.size() <= maxSamples,
         "音频为空或超过工作区限制");
  ensure(audio.rate >= 7350 && audio.rate <= 384000,
         "请使用 7,350 至 384,000 Hz 的音频");
  peaks = ye::peaksBySize(audio.samples, audio.channels, block);
}
Asset newAsset(QString name, Audio data) {
  return {id(), name, std::make_shared<Source>(std::move(data)), {}};
}
Track newTrack(int index) {
  static const QStringList colors{"teal", "purple", "amber", "blue"};
  return {id(),
          QString("轨道 %1").arg(index + 1),
          colors.at(index % 4),
          0,
          0,
          false,
          false,
          {}};
}
Project newProject() {
  Project p;
  p.tracks = {newTrack(0), newTrack(1)};
  return p;
}
double Project::duration() const {
  double end = 0;
  for (auto &t : tracks)
    for (auto &clip : t.clips)
      end = std::max(end, clip.end());
  return end;
}
const Asset *Project::find(const QString &asset) const {
  for (auto &a : assets)
    if (a.id == asset)
      return &a;
  return nullptr;
}
void Project::replace(int index, Asset value) {
  auto length = value.duration();
  for (auto &t : tracks) {
    for (qsizetype i = t.clips.size(); i-- > 0;) {
      auto &c = t.clips[i];
      if (c.asset != value.id)
        continue;
      c.length = std::min(c.length, length - c.offset);
      if (c.length <= 0)
        t.clips.removeAt(i);
      else {
        c.fadeIn = std::min(c.fadeIn, c.length);
        c.fadeOut = std::min(c.fadeOut, c.length);
      }
    }
  }
  assets[index] = std::move(value);
}
QByteArray serialize(const Project &p, const Cancel &cancel) {
  QJsonArray tracks;
  for (auto &t : p.tracks) {
    QJsonArray clips;
    for (auto &c : t.clips) {
      QJsonObject clip{{"id", c.id},          {"asset", c.asset},
                       {"start", c.start},    {"offset", c.offset},
                       {"length", c.length},  {"fadeIn", c.fadeIn},
                       {"fadeOut", c.fadeOut}};
      if (!c.label.isNull())
        clip["label"] = c.label;
      clips.append(clip);
    }
    tracks.append(QJsonObject{{"id", t.id},
                              {"name", t.name},
                              {"color", t.color},
                              {"gain", t.gain},
                              {"pan", t.pan},
                              {"mute", t.mute},
                              {"solo", t.solo},
                              {"clips", clips}});
  }
  auto result = compact({{"version", 1},
                         {"name", p.name},
                         {"markers", markers(p.markers)},
                         {"settings", p.settings},
                         {"tracks", tracks}});
  result.chop(1);
  result += ",\"assets\":[";
  // Samples can dominate memory. Append round-trippable floats directly
  // instead of allocating a separate JSON object per sample.
  for (qsizetype i = 0; i < p.assets.size(); i++) {
    auto &a = p.assets.at(i);
    if (i)
      result += ',';
    auto meta = compact({{"id", a.id},
                         {"name", a.name},
                         {"markers", markers(a.markers)},
                         {"settings", a.settings}});
    meta.chop(1);
    result += meta;
    auto &audio = a.source->audio;
    result +=
        ",\"buffer\":{\"channels\":" + QByteArray::number(audio.channels) +
        ",\"sampleRate\":" + QByteArray::number(audio.rate) + ",\"samples\":[";
    char buffer[64];
    for (size_t j = 0; j < audio.samples.size(); j++) {
      if ((j & 65535) == 0) {
        checkCancelled(cancel);
        ensure(result.size() < maxProject, "工程过大，请分段保存");
      }
      if (j)
        result += ',';
      auto end = std::to_chars(buffer, buffer + sizeof(buffer),
                               audio.samples[j], std::chars_format::general);
      ensure(end.ec == std::errc(), "样本写入失败");
      result.append(buffer, end.ptr - buffer);
    }
    result += "]}}";
  }
  result += "]}";
  ensure(result.size() <= maxProject, "工程过大，请分段保存");
  return result;
}
Project parseProject(const QByteArray &bytes, const Cancel &cancel) {
  ensure(bytes.size() <= maxProject, "工程超过大小限制");
  auto root = QJsonDocument::fromJson(bytes).object();
  ensure(root.value("version").toInt() == 1 && root["name"].isString() &&
             root["assets"].isArray() && root["tracks"].isArray() &&
             root["markers"].isArray(),
         "无法读取此版本的乐工程");
  Project p;
  p.name = root["name"].toString();
  p.settings = effects(root["settings"].toObject());
  p.markers = parseMarkers(root["markers"]);
  size_t count = 0;
  QSet<QString> assets, tracks, clips;
  for (auto v : root["assets"].toArray()) {
    checkCancelled(cancel);
    auto a = v.toObject();
    auto buffer = a["buffer"].toObject();
    auto rate = buffer["sampleRate"].toInt();
    auto channels = buffer["channels"].toInt();
    ensure(rate >= 7350 && rate <= 384000 && channels >= 1 && channels <= 32,
           "工程中有不支持的音频格式");
    Audio audio{uint32_t(rate), uint16_t(channels), {}};
    auto samples = buffer["samples"].toArray();
    count += size_t(samples.size());
    ensure(count <= maxSamples, "工程内音频总量超出限制");
    audio.samples.reserve(size_t(samples.size()));
    for (auto sample : samples) {
      auto n = sample.toDouble(NAN);
      ensure(std::isfinite(n) &&
                 std::abs(n) <= std::numeric_limits<float>::max(),
             "工程中有无效音频样本");
      audio.samples.push_back(float(n));
    }
    p.assets.append(Asset{uniqueId(a, assets), a["name"].toString(),
                          std::make_shared<Source>(std::move(audio)),
                          parseMarkers(a["markers"]),
                          effects(a["settings"].toObject())});
  }
  for (auto v : root["tracks"].toArray()) {
    auto t = v.toObject();
    ensure(t["clips"].isArray(), "工程中的轨道缺少片段");
    Track track{uniqueId(t, tracks),     t["name"].toString(),
                t["color"].toString(),   number(t, "gain", -120, 60),
                number(t, "pan", -1, 1), t["mute"].toBool(),
                t["solo"].toBool(),      {}};
    for (auto value : t["clips"].toArray()) {
      auto o = value.toObject();
      Clip clip{uniqueId(o, clips),    o["asset"].toString(),
                o["label"].toString(), number(o, "start"),
                number(o, "offset"),   number(o, "length"),
                number(o, "fadeIn"),   number(o, "fadeOut")};
      auto *a = p.find(clip.asset);
      ensure(a && clip.length > 0 &&
                 clip.offset + clip.length <= a->duration() + .0001,
             "片段缺少素材或长度越界");
      clip.fadeIn = std::min(clip.fadeIn, clip.length);
      clip.fadeOut = std::min(clip.fadeOut, clip.length);
      track.clips.append(clip);
    }
    p.tracks.append(track);
  }
  return p;
}
Asset openAudio(const QUrl &url) {
  auto suffix = QFileInfo(url.toLocalFile()).suffix().toLower();
  auto supported = formats + QStringList{"mp4", "mov", "latm"};
  auto data = fang::read(url, supported, 1024ll * 1024 * 1024);
  ye::ByteView src{reinterpret_cast<const uint8_t *>(data.constData()),
                   size_t(data.size())};
  Audio audio;
  if (suffix == "wav" || suffix == "wave")
    audio = ye::decodeWave(src);
  else if (suffix == "mp3")
    audio = ye::decodeMp3(src);
  else if (suffix == "flac")
    audio = ye::decodeFlac(src);
  else if (suffix == "aac" || suffix == "latm")
    audio = ye::decodeAac(src);
  else
    audio = ye::decodeMp4Audio(src);
  return newAsset(url.fileName(), std::move(audio));
}
QByteArray encode(const Audio &audio, const QString &ext, unsigned kbps) {
  ensure(audio.frames() > 0, "没有可导出的音频");
  ye::Bytes result;
  if (ext == "wav" || ext == "wave")
    result = ye::encodeWave(audio, ye::Pcm::S24);
  else if (ext == "flac")
    result = ye::encodeFlac(audio, 24);
  else {
    ensure(audio.channels <= 2, "请先将多声道素材混缩为双声道");
    ensure(kbps >= 48 && kbps <= 320, "压缩音频码率超出范围");
    Audio resampled;
    if (audio.rate != 32000 && audio.rate != 44100 && audio.rate != 48000)
      resampled = ye::resample(audio, 48000);
    const auto &pcm = resampled.samples.empty() ? audio : resampled;
    if (ext == "mp3")
      result = ye::encodeMp3(pcm, kbps);
    else if (ext == "aac")
      result = ye::encodeAac(pcm, kbps);
    else if (ext == "m4a")
      result = ye::encodeM4a(pcm, kbps);
    else
      throw std::runtime_error("请使用 WAV、FLAC、MP3、M4A 或 AAC");
  }
  return QByteArray(reinterpret_cast<const char *>(result.data()),
                    qsizetype(result.size()));
}
void saveProject(const QUrl &url, const Project &p, const Cancel &cancel) {
  auto path = fang::localPath(url, {"yue"});
  auto bytes = serialize(p, cancel);
  checkCancelled(cancel);
  if (QFileInfo::exists(path)) {
    auto backup = path + ".bak";
    if (!QFileInfo::exists(backup))
      ensure(QFile::copy(path, backup), "无法备份原工程，保存已取消");
  }
  checkCancelled(cancel);
  fang::save(url, {"yue"}, bytes);
}
void saveAudio(const QUrl &url, const Audio &audio, unsigned bitrate,
               const Cancel &cancel) {
  const auto path = fang::localPath(url, formats);
  auto bytes = encode(audio, QFileInfo(path).suffix().toLower(), bitrate);
  checkCancelled(cancel);
  fang::save(url, formats, bytes);
}
Audio slice(const Audio &a, Range range) {
  auto begin = frame(range.start, a), end = frame(range.end, a);
  ensure(end > begin, "请至少选择一个采样点");
  auto samples = a.samples.data();
  return {a.rate,
          a.channels,
          {samples + begin * a.channels, samples + end * a.channels}};
}
void edit(Asset &asset, Range range, const QString &op,
          const Audio *clipboard) {
  const auto &a = asset.source->audio;
  auto begin = frame(range.start, a), end = frame(range.end, a);
  ensure(end >= begin && (end > begin || op == "paste"),
         "请先拖选要处理的区间");
  Audio out{a.rate, a.channels, {}};
  if (op == "cut" || op == "trim" || op == "paste") {
    Audio insert;
    if (op == "paste") {
      ensure(clipboard && !clipboard->samples.empty(), "请先复制一个区间");
      insert = *clipboard;
      if (insert.rate != a.rate)
        insert = ye::resample(insert, a.rate);
      if (insert.channels != a.channels) {
        if (a.channels <= 2)
          insert = ye::remix(insert, a.channels);
        else {
          Audio mapped{a.rate, a.channels, {}};
          ensure(insert.frames() <= maxSamples / a.channels, "粘贴的音频过长");
          mapped.samples.resize(insert.frames() * a.channels);
          for (size_t i = 0; i < insert.frames(); i++)
            for (unsigned c = 0; c < a.channels; c++) {
              if (c < insert.channels || insert.channels == 1)
                mapped.samples[i * a.channels + c] =
                    insert.samples[i * insert.channels + c % insert.channels];
            }
          insert = std::move(mapped);
        }
      }
    }
    if (op == "trim")
      out = slice(a, range);
    else {
      auto samples =
          a.samples.size() - (end - begin) * a.channels + insert.samples.size();
      ensure(samples > 0 && samples <= maxSamples,
             "请至少保留一个采样点，并确认粘贴长度未超限");
      out.samples.reserve(samples);
      auto data = a.samples.data();
      out.samples.insert(out.samples.end(), data, data + begin * a.channels);
      out.samples.insert(out.samples.end(), insert.samples.begin(),
                         insert.samples.end());
      out.samples.insert(out.samples.end(), data + end * a.channels,
                         data + a.samples.size());
    }
    double first = double(begin) / a.rate, last = double(end) / a.rate;
    auto shifted = [&](double t) -> double {
      if (op == "trim")
        return t >= first && t <= last ? t - first : -1;
      if (t < first)
        return t;
      if (t < last)
        return -1;
      return t - last + first +
             double(insert.samples.size()) / a.channels / a.rate;
    };
    QList<Marker> markers;
    for (auto mark : std::as_const(asset.markers)) {
      mark.time = shifted(mark.time);
      if (mark.time >= 0)
        markers.append(mark);
    }
    asset.markers = markers;
    QJsonArray points;
    for (auto v : asset.settings["envelope"].toArray()) {
      auto point = v.toObject();
      auto t = shifted(point["time"].toDouble());
      if (t < 0)
        continue;
      point["time"] = t;
      points.append(point);
    }
    asset.settings["envelope"] = points;
  } else {
    ensure(op == "reverse" || op == "fadeIn" || op == "fadeOut" ||
               op == "silence",
           "未知波形操作");
    out = a;
    if (op == "reverse")
      out.reverse(begin, end);
    else
      for (size_t i = begin; i < end; i++) {
        auto x = double(i - begin) / std::max<size_t>(1, end - begin - 1);
        auto gain = op == "fadeIn" ? x : op == "fadeOut" ? 1 - x : 0.;
        for (unsigned c = 0; c < a.channels; c++)
          out.samples[i * a.channels + c] *= float(gain);
      }
  }
  asset.source = std::make_shared<Source>(std::move(out));
}
void crossfade(Track &t, int i) {
  ensure(i >= 0 && i < t.clips.size(), "请先选择片段");
  auto &c = t.clips[i];
  Clip *other = nullptr;
  double best = 0;
  for (auto &k : t.clips) {
    double overlap = std::min(c.end(), k.end()) - std::max(c.start, k.start);
    if (overlap > best && (c.start - k.start) * (c.end() - k.end()) > 0) {
      best = overlap;
      other = &k;
    }
  }
  ensure(other, "请先让同轨两个片段的首尾重叠");
  if (other->start < c.start) {
    other->fadeOut = best;
    c.fadeIn = best;
  } else {
    other->fadeIn = best;
    c.fadeOut = best;
  }
}
} // namespace yue
