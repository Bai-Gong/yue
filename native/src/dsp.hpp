#pragma once
#include "session.hpp"
#include <QImage>
namespace yue {
struct Meters {
  double peak, rms, truePeak, integrated, momentary, range;
  bool shortClip;
  QVariantMap values() const;
};
Meters measure(const Audio &, const Cancel &cancel = {});
double matchedOutput(const Meters &, double target, double current,
                     double ceiling = -1);
void process(Audio &, const QJsonObject &, double start, bool includeTail,
             const Cancel &cancel = {});
void repair(Audio &audio, Range range, const QString &operation, double amount,
            double low, double high, const Cancel &cancel = {});
QImage spectrogram(const Audio &, Range range, QSize resolution,
                   const Cancel &cancel = {});
} // namespace yue
