#include "waveview.hpp"
#include <fang/application.hpp>
int main(int argc, char **argv) {
  fang::Application app(argc, argv, QStringLiteral("百工·乐"));
  qmlRegisterUncreatableType<Studio>("Baigong.Yue", 1, 0, "Studio",
                                     "Use the window controller");
  qmlRegisterType<WaveView>("Baigong.Yue", 1, 0, "WaveView");
  Studio backend;
  return app.run(backend);
}
