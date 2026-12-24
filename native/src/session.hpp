#pragma once
#include <QJsonObject>
#include <QList>
#include <QUrl>
#include <QVariant>
#include <atomic>
#include <memory>
#include <ye/audio.hpp>
#include <ye/filter.hpp>
namespace yue {
using ye::Audio;
using Cancel = std::shared_ptr<std::atomic_bool>;
inline void checkCancelled(const Cancel &cancel) {
  if (cancel && cancel->load())
    throw std::runtime_error("操作已取消");
}
inline void ensure(bool ok, const char *error) {
  if (!ok)
    throw std::runtime_error(error);
}
QString id();
QString timecode(double seconds);
QJsonObject effects(QJsonObject source = {});
struct Marker {
  QString id, name;
  double time = 0;
};
struct Range {
  double start = 0, end = 0;
  double length() const { return end - start; }
};
struct Source {
  Audio audio;
  ye::Peaks peaks;
  explicit Source(Audio data);
  double duration() const { return double(audio.frames()) / audio.rate; }
  static constexpr size_t block = 256;
};
struct Asset {
  QString id, name;
  std::shared_ptr<const Source> source;
  QList<Marker> markers;
  QJsonObject settings = effects();
  double duration() const { return source->duration(); }
};
struct Clip {
  QString id, asset, label;
  double start = 0, offset = 0, length = 0, fadeIn = 0, fadeOut = 0;
  double end() const { return start + length; }
};
struct Track {
  QString id, name, color;
  double gain = 0, pan = 0;
  bool mute = false, solo = false;
  QList<Clip> clips;
};
struct Project {
  QString name = "未命名工程";
  QList<Asset> assets;
  QList<Track> tracks;
  QList<Marker> markers;
  QJsonObject settings = effects();
  double duration() const;
  const Asset *find(const QString &asset) const;
  void replace(int index, Asset value);
};
Asset newAsset(QString name, Audio data);
Track newTrack(int index);
Project newProject();
QByteArray serialize(const Project &project, const Cancel &cancel = {});
Project parseProject(const QByteArray &bytes, const Cancel &cancel = {});
Asset openAudio(const QUrl &url);
QByteArray encode(const Audio &audio, const QString &extension,
                  unsigned bitrate);
void saveProject(const QUrl &url, const Project &, const Cancel &cancel = {});
void saveAudio(const QUrl &url, const Audio &, unsigned bitrate,
               const Cancel &cancel = {});
Audio slice(const Audio &audio, Range range);
void edit(Asset &asset, Range range, const QString &operation,
          const Audio *clipboard = nullptr);
void crossfade(Track &track, int index);
Audio render(const Project &project, int asset, Range range, uint32_t rate,
             uint16_t channels, const Cancel &cancel = {});
} // namespace yue
