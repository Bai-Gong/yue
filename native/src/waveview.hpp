#pragma once
#include "studio.hpp"
#include <QPointer>
#include <QQuickPaintedItem>
class WaveView : public QQuickPaintedItem {
  Q_OBJECT
  Q_PROPERTY(Studio *studio READ studio WRITE setStudio NOTIFY studioChanged)
  QPointer<Studio> app;
  int dragTrack = -1, dragClip = -1, target = -1;
  double down = 0, offset = 0, preview = 0;
  QPointF press;
  bool selecting = false, dragging = false;
  double left() const;
  double lane() const;
  double time(double x) const;
  int row(double y) const;
  void paint(QPainter *p) override;
  void mousePressEvent(QMouseEvent *event) override;
  void mouseMoveEvent(QMouseEvent *event) override;
  void mouseReleaseEvent(QMouseEvent *event) override;
  void mouseDoubleClickEvent(QMouseEvent *event) override;
  void mouseUngrabEvent() override;
  void wheelEvent(QWheelEvent *event) override;

public:
  explicit WaveView(QQuickItem *parent = nullptr);
  Studio *studio() const { return app; }
  void setStudio(Studio *);
signals:
  void studioChanged();
};
