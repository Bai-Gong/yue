#include "waveview.hpp"
#include <QGuiApplication>
#include <QJsonArray>
#include <QPainter>
#include <QStyleHints>
#include <cmath>
using namespace yue;
namespace {
constexpr double top = 32;
const QColor canvas("#12252d"), grid("#28404a"), dim("#9eb5bd"), ink("#e5f0f1"),
    orange("#ffc979"), mint("#82debf");
QColor tone(QString name) {
  if (name == "blue")
    return QColor("#73c3eb");
  if (name == "purple")
    return QColor("#beacf6");
  if (name == "amber")
    return orange;
  return mint;
}
void wave(QPainter &p, const Source &source, QRectF bounds, double first,
          double seconds, int channel, QColor color) {
  if (bounds.width() <= 0 || bounds.height() <= 0 || seconds <= 0)
    return;
  const auto &a = source.audio;
  const auto n = a.frames();
  const auto step = seconds * a.rate / bounds.width();
  auto coord = [&](double pos) {
    return size_t(
        std::clamp(std::floor(first * a.rate + pos * step), 0., double(n)));
  };
  p.save();
  p.setClipRect(bounds, Qt::IntersectClip);
  double middle = bounds.center().y();
  double amplitude = bounds.height() * .46;
  p.setPen(QColor(87, 139, 149, 116));
  p.drawLine(QPointF(bounds.left(), middle), QPointF(bounds.right(), middle));
  int from = std::max(0, int(std::floor(bounds.left())));
  int to = int(std::ceil(std::min(bounds.right(), double(p.window().width()))));
  QPolygonF points;
  QVector<QLineF> lines;
  auto c = unsigned(channel < 0 ? 0 : channel);
  unsigned last = channel < 0 ? a.channels : c + 1;
  for (int x = from; x < to; x++) {
    auto start = coord(x - bounds.left()),
         end = std::min(n, std::max(start + 1, coord(x + 1 - bounds.left())));
    if (start >= end)
      continue;
    float lo = INFINITY, hi = -INFINITY;
    for (unsigned ch = c; ch < last; ch++) {
      auto sample = [&](size_t i) {
        float v = a.samples[i * a.channels + ch];
        lo = std::min(lo, v);
        hi = std::max(hi, v);
      };
      size_t i = start;
      while (i < end && i % Source::block)
        sample(i++);
      while (i + Source::block <= end) {
        auto &v = source.peaks[ch][i / Source::block];
        lo = std::min(lo, v.min);
        hi = std::max(hi, v.max);
        i += Source::block;
      }
      while (i < end)
        sample(i++);
    }
    double px = x;
    if (step < 2)
      points.append({px, middle - (hi + lo) * .5 * amplitude});
    else
      lines.append(QLineF(px, middle - hi * amplitude, px,
                          middle - lo * amplitude + .75));
  }
  p.setPen(QPen(color, 1.1));
  if (!points.isEmpty()) {
    p.setRenderHint(QPainter::Antialiasing);
    p.drawPolyline(points);
  } else if (!lines.isEmpty())
    p.drawLines(lines);
  p.restore();
}
} // namespace
WaveView::WaveView(QQuickItem *parent) : QQuickPaintedItem(parent) {
  setAcceptedMouseButtons(Qt::LeftButton);
  setOpaquePainting(true);
  setFillColor(canvas);
}
void WaveView::setStudio(Studio *s) {
  if (app == s)
    return;
  if (app)
    disconnect(app, nullptr, this, nullptr);
  app = s;
  if (app) {
    connect(app, &Studio::changed, this, [this] { update(); });
    connect(app, &Studio::moved, this, [this] { update(); });
  }
  emit studioChanged();
  update();
}
double WaveView::left() const { return app->state.mix ? 104. : 0.; }
double WaveView::lane() const {
  return (height() - top) / std::max(1, int(app->project().tracks.size()));
}
double WaveView::time(double x) const {
  auto f = (x - left()) / std::max(1., width() - left());
  return std::clamp(app->begin + f * app->visibleSeconds(), 0., app->extent());
}
int WaveView::row(double y) const {
  return int(std::floor((y - top) / std::max(1., lane())));
}
void WaveView::paint(QPainter *paint) {
  auto &p = *paint;
  p.fillRect(boundingRect(), canvas);
  if (!app || width() <= left() + 2 || height() <= top)
    return;
  auto font = QGuiApplication::font();
  font.setPixelSize(12);
  p.setFont(font);
  auto &state = app->state;
  auto &project = app->project();
  const double pos = app->begin, span = app->visibleSeconds(), x0 = left(),
               wide = width() - x0;
  auto x = [&](double t) { return x0 + (t - pos) * wide / span; };
  const double interval = span * 95 / wide;
  double base = std::pow(10., std::floor(std::log10(interval)));
  const auto tick = (interval > 5 * base   ? 10.
                     : interval > 2 * base ? 5.
                     : interval > base     ? 2.
                                           : 1.) *
                    base;
  p.fillRect(QRectF(0, 0, width(), top), QColor("#1b343e"));
  for (double t = std::floor(pos / tick) * tick; t < pos + span; t += tick) {
    double at = x(t);
    if (at < x0 - .1)
      continue;
    p.setPen(grid);
    p.drawLine(QPointF(at, top - 7), QPointF(at, height()));
    for (int j = 1; j < 5; j++) {
      double sub = x(t + j * .2 * tick);
      p.drawLine(QPointF(sub, top - 4), QPointF(sub, top));
    }
    p.setPen(dim);
    p.drawText(QPointF(at + 5, 18), tick >= 1 ? timecode(t).section('.', 0, 0)
                                    : tick < .001 ? QString::number(t, 'f', 5)
                                                  : timecode(t));
  }
  if (state.mix) {
    p.setPen(dim);
    p.drawText(QPointF(13, 19), "多轨编排");
    for (int i = 0; i < project.tracks.size(); i++) {
      auto &t = project.tracks[i];
      auto color = tone(t.color);
      double y = top + i * lane();
      QRectF label(0, y, x0, lane() - 1);
      p.fillRect(label,
                 i == state.track ? QColor("#2e4c52") : QColor("#1b333c"));
      p.fillRect(QRectF(0, y, 3, lane() - 1), color);
      p.setPen(ink);
      p.drawText(
          QRectF(12, y + 10, x0 - 20, 20), Qt::AlignVCenter,
          p.fontMetrics().elidedText(t.name, Qt::ElideRight, int(x0) - 22));
      p.setPen(dim);
      p.drawText(QPointF(12, y + 46), QString::number(t.gain, 'f', 1) + " dB");
      QString flags;
      if (t.mute)
        flags += "静音  ";
      if (t.solo)
        flags += "独奏  ";
      if (i == app->armed)
        flags += "录音";
      p.setPen(i == app->armed ? QColor("#ff9d8a") : color);
      p.drawText(QPointF(12, y + 68), flags);
      p.setPen(grid);
      p.drawLine(QPointF(x0, y + lane() - 1), QPointF(width(), y + lane() - 1));
      p.save();
      p.setClipRect(QRectF(x0, top, wide, height() - top));
      if (t.mute)
        p.setOpacity(.46);
      for (int j = 0; j < t.clips.size(); j++) {
        auto &c = t.clips[j];
        auto *a = project.find(c.asset);
        if (!a || c.end() <= pos || c.start >= pos + span)
          continue;
        auto box = QRectF(x(c.start), y + 5,
                          std::max(2., wide * c.length / span), lane() - 11);
        bool active = i == state.track && j == state.clip;
        p.setBrush(color.darker(300));
        p.setPen(QPen(active ? orange : color, active ? 2 : 1));
        p.drawRoundedRect(box, 4, 4);
        p.save();
        p.setClipRect(box, Qt::IntersectClip);
        p.setPen(ink);
        auto label = c.label.isEmpty() ? a->name : c.label;
        p.drawText(QPointF(std::max(x0, box.x()) + 7, box.y() + 16), label);
        wave(p, *a->source, box.adjusted(0, 22, 0, -4), c.offset, c.length, -1,
             color);
        p.setPen(QPen(QColor(255, 255, 255, 190), 1.4));
        if (c.fadeIn > 0)
          p.drawLine(box.bottomLeft(),
                     QPointF(x(c.start + c.fadeIn), box.y() + 3));
        if (c.fadeOut > 0)
          p.drawLine(box.bottomRight(),
                     QPointF(x(c.end() - c.fadeOut), box.y() + 3));
        p.restore();
      }
      p.restore();
    }
    if (dragging && dragTrack >= 0 && target >= 0 &&
        dragTrack < project.tracks.size()) {
      auto &parts = project.tracks[dragTrack].clips;
      if (dragClip >= 0 && dragClip < parts.size()) {
        p.setPen(QPen(orange, 2));
        p.setBrush(QColor(255, 209, 137, 64));
        p.drawRoundedRect(QRectF(x(preview), top + target * lane() + 5,
                                 parts[dragClip].length * wide / span,
                                 lane() - 11),
                          4, 4);
      }
    }
  } else if (auto *a = app->active()) {
    if (!app->spectrum.isNull()) {
      auto &image = app->spectrum;
      p.drawImage(QRectF(0, top, wide, height() - top), image,
                  QRectF(pos * image.width() / app->extent(), 0,
                         span * image.width() / app->extent(), image.height()));
      p.setPen(ink);
      for (int i = 0; i <= 4; i++) {
        auto hz = a->source->audio.rate * .5 *
                  std::pow(100. / a->source->audio.rate, i * .25);
        p.drawText(QPointF(8, top + 18 + (height() - top - 28) * i * .25),
                   QString::number(qRound(hz)) + " Hz");
      }
    } else {
      auto count = a->source->audio.channels;
      auto h = (height() - top) / count;
      for (int c = 0; c < count; c++) {
        p.setPen(grid);
        double y = top + h * c;
        for (double level : {.25, .75, 1.})
          p.drawLine(QPointF(0, y + h * level),
                     QPointF(width(), y + h * level));
        wave(p, *a->source, QRectF(0, y, wide, h), pos, span, c,
             c % 2 ? QColor("#80bde1") : mint);
        if (h > 40) {
          p.setPen(dim);
          p.drawText(QPointF(10, y + 20), count == 1 ? "单声道"
                                          : count == 2
                                              ? (c ? "R · 右" : "L · 左")
                                              : QString("声道 %1").arg(c + 1));
          p.drawText(QPointF(width() - 58, y + 20), "0 dB");
        }
      }
    }
  }
  p.setClipRect(QRectF(x0, 0, wide, height()));
  auto env = state.mix       ? project.settings["envelope"].toArray()
             : app->active() ? app->active()->settings["envelope"].toArray()
                             : QJsonArray{};
  if (!env.isEmpty()) {
    p.setBrush(orange);
    p.setPen(QPen(orange, 1.3));
    QPointF previous(x(0), top + (height() - top) / 3);
    for (auto v : env) {
      auto point = v.toObject();
      double y =
          top + (height() - top) *
                    std::clamp((12 - point["gainDb"].toDouble()) / 36., 0., 1.);
      QPointF now(x(point["time"].toDouble()), y);
      p.drawLine(previous, now);
      p.drawEllipse(now, 3, 3);
      previous = now;
    }
    p.drawLine(previous, QPointF(width(), previous.y()));
  }
  if (app->selected.length() > 0) {
    double a = x(app->selected.start), b = x(app->selected.end);
    p.fillRect(QRectF(a, top, b - a, height() - top),
               QColor(139, 201, 244, 65));
    p.setPen(QColor("#a1dbff"));
    for (auto edge : {a, b})
      p.drawLine(QPointF(edge, top), QPointF(edge, height()));
  }
  for (auto &m : app->markers()) {
    double at = x(m.time);
    p.setPen(orange);
    p.drawLine(QPointF(at, 23), QPointF(at, height()));
    p.drawText(QPointF(at + 5, 46), m.name);
  }
  double cx = x(app->cursor);
  p.setPen(QPen(QColor("#ff8777"), 1.6));
  p.drawLine(QPointF(cx, 21), QPointF(cx, height()));
  p.setBrush(QColor("#ff8777"));
  p.drawPolygon(QPolygonF{{cx - 4, 23}, {cx + 4, 23}, {cx, 30}});
}
void WaveView::mousePressEvent(QMouseEvent *e) {
  if (!app || app->busy() || app->recording())
    return;
  forceActiveFocus(Qt::MouseFocusReason);
  press = e->position();
  down = time(press.x());
  dragging = false;
  dragTrack = dragClip = -1;
  selecting = false;
  if (app->state.mix && press.y() >= top) {
    auto i = row(press.y());
    if (i < 0 || i >= app->project().tracks.size())
      return;
    auto &parts = app->project().tracks[i].clips;
    if (press.x() < left()) {
      app->choose(i);
      return;
    }
    if (!(e->modifiers() & Qt::ShiftModifier)) {
      for (int j = int(parts.size()) - 1; j >= 0; j--) {
        auto &c = parts[j];
        if (down >= c.start && down < c.end()) {
          dragTrack = i;
          dragClip = j;
          offset = down - c.start;
          target = i;
          preview = c.start;
          app->choose(i, j);
          app->seek(down);
          return;
        }
      }
    }
    app->choose(i);
  }
  if (press.x() >= left()) {
    app->select(down, down);
    selecting = press.y() >= top;
  }
}
void WaveView::mouseMoveEvent(QMouseEvent *e) {
  if (!app || app->busy() || app->recording())
    return;
  auto pos = e->position();
  if (dragTrack >= 0) {
    if (!dragging && (pos - press).manhattanLength() <
                         QGuiApplication::styleHints()->startDragDistance())
      return;
    dragging = true;
    target = std::clamp(row(pos.y()), 0,
                        std::max(0, int(app->project().tracks.size()) - 1));
    preview = std::max(0., time(pos.x()) - offset);
    if (app->snap)
      preview = std::round(preview * 10) / 10;
    update();
  } else if (selecting)
    app->select(down, time(pos.x()));
  else if (press.y() < top)
    app->seek(time(pos.x()));
}
void WaveView::mouseReleaseEvent(QMouseEvent *e) {
  if (app && dragging)
    app->moveClip(dragTrack, dragClip, target, preview);
  else if (app && selecting)
    app->select(down, time(e->position().x()));
  mouseUngrabEvent();
}
void WaveView::mouseUngrabEvent() {
  dragging = selecting = false;
  dragTrack = dragClip = -1;
  update();
}
void WaveView::mouseDoubleClickEvent(QMouseEvent *) {
  if (!app)
    return;
  if (app->state.mix && app->clip()) {
    auto asset = app->clip()->asset;
    for (int i = 0; i < app->project().assets.size(); i++)
      if (app->project().assets[i].id == asset) {
        app->mode(false, i);
        return;
      }
  } else
    app->action("all");
}
void WaveView::wheelEvent(QWheelEvent *e) {
  if (!app)
    return;
  auto d = e->angleDelta();
  if (e->modifiers() & Qt::ControlModifier)
    app->scale(d.y() > 0 ? 1 : -1, time(e->position().x()));
  else if (d.x() || !app->state.mix)
    app->scroll(app->begin -
                (d.x() ? d.x() : d.y()) * app->visibleSeconds() / 1200.);
  else
    e->ignore();
}
