#pragma once
#include "dsp.hpp"
#include <QElapsedTimer>
#include <QFutureWatcher>
#include <QTimer>
#include <ye/device.hpp>
class Studio : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariantMap info READ info NOTIFY changed)
  Q_PROPERTY(QVariantMap transport READ transport NOTIFY moved)
  Q_PROPERTY(bool busy READ busy NOTIFY jobChanged)
  Q_PROPERTY(QString job READ job NOTIFY jobChanged)
  Q_PROPERTY(bool loop MEMBER loop NOTIFY loopChanged)
  Q_PROPERTY(bool snap MEMBER snap NOTIFY snapChanged)
  Q_PROPERTY(bool recording READ recording NOTIFY moved)
  Q_PROPERTY(bool playing READ playing NOTIFY moved)
  Q_PROPERTY(bool modified READ modified NOTIFY changed)
  Q_PROPERTY(bool spectrumVisible READ spectrumVisible NOTIFY changed)
  using Project = yue::Project;
  using Audio = yue::Audio;
  using Range = yue::Range;
  using Cancel = yue::Cancel;
  struct State {
    Project project = yue::newProject();
    int asset = -1, track = 0, clip = -1;
    bool mix = false;
    quint64 revision = 0;
  };
  State state;
  QList<State> past, future;
  quint64 nextRevision = 1, saved = 0;
  QUrl path;
  QVariantMap meters;
  QImage spectrum;
  Range selected;
  double cursor = 0, begin = 0, zoom = 1, origin = 0, playLength = 0;
  bool loop = false, snap = true, monitorLoop = false;
  int armed = -1;
  std::shared_ptr<const Audio> clipboard;
  QString activity;
  Cancel cancel;
  struct Result {
    Project project;
    Audio audio{};
    QImage image;
    QVariantMap report;
    QString error, message;
  };
  QFutureWatcher<Result> watcher;
  std::function<void(Result)> apply;
  ye::PcmDevice device;
  QTimer timer;
  QElapsedTimer heartbeat;
  uint64_t lastCount = 0;
  Audio take{};
  size_t available = 0;
  float level = 0;
  bool output = false, requesting = false;
  void run(QString name, std::function<void(Result &, const Cancel &)> work,
           std::function<void(Result)> accept = {});
  void change(std::function<void(State &)> edit);
  void commit(State next);
  void install(Project p, QUrl url);
  void resetView();
  void notify();
  void updateDevice();
  void startCapture();

  void drain();
  void switchHistory(bool redo);
  void play(Audio audio, double first);
  void prepare(QString type, int source, Range range, QUrl file, uint32_t rate,
               uint16_t channels, unsigned bitrate, double target);
  Range scope(bool selection) const;
  const yue::Asset *active() const;
  const yue::Track *track() const;
  const yue::Clip *clip() const;
  const QList<yue::Marker> &markers() const;
  friend class WaveView;

public:
  explicit Studio(QObject *parent = nullptr);
  ~Studio() override;
  void appendTake(Audio recorded);
  const Project &project() const { return state.project; }
  bool busy() const { return !activity.isEmpty() || requesting; }
  bool modified() const { return state.revision != saved; }
  bool recording() const { return device.recording(); }
  bool playing() const { return output; }
  bool spectrumVisible() const { return !spectrum.isNull(); }
  QVariantMap info() const;
  QVariantMap transport() const;
  QString job() const {
    return requesting ? QString("等待麦克风授权") : activity;
  }
  double duration() const;
  double extent() const;
  double visibleSeconds() const;
  Q_INVOKABLE void files(QList<QUrl> urls);
  Q_INVOKABLE void save(QUrl url = {});
  Q_INVOKABLE void cancelJob();
  Q_INVOKABLE void mode(bool mix, int asset = -1);
  Q_INVOKABLE void seek(double time);
  Q_INVOKABLE void select(double first, double last);
  Q_INVOKABLE void scroll(double time);
  Q_INVOKABLE void scale(int amount, double center = -1);
  Q_INVOKABLE void choose(int track, int clip = -1);
  Q_INVOKABLE void moveClip(int from, int index, int to, double time);
  Q_INVOKABLE void updateTrack(int index, QString key, QVariant value);
  Q_INVOKABLE void updateClip(QString key, QVariant value);
  Q_INVOKABLE void action(QString name, QVariant argument = {});
  Q_INVOKABLE void marker(int index, QString text);
  Q_INVOKABLE void effect(QString key, QVariant value);
  Q_INVOKABLE void fix(QString type, double amount, double low, double high);
  Q_INVOKABLE void publish(QString type, int scope, QUrl file, int rate,
                           int channels, int bitrate, double target = -16);
  Q_INVOKABLE void batch(QUrl folder);
  Q_INVOKABLE void record();
  Q_INVOKABLE void stop();
  Q_INVOKABLE QString clock(double t) const { return yue::timecode(t); }
signals:
  void changed();
  void moved();
  void jobChanged();
  void snapChanged();
  void loopChanged();
  void failed(QString reason);
  void notice(QString message);
  void savedProject();
};
