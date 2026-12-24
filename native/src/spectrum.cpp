#include "dsp.hpp"
#include <cmath>
#include <complex>
#include <numbers>
namespace yue {
namespace {
constexpr double pi = std::numbers::pi;
using Complex = std::complex<double>;
struct Fourier {
  int size;
  std::vector<Complex> v, roots;
  std::vector<int> rev;
  std::vector<double> window;
  Fourier(int n) : size(n), v(n), roots(n / 2), rev(n), window(n) {
    for (int i = 0; i < n; i++) {
      rev[i] = (rev[i / 2] >> 1) | ((i & 1) * n / 2);
      window[i] = .5 - .5 * std::cos(2 * pi * i / n);
      if (i < n / 2)
        roots[i] = std::polar(1., -2 * pi * i / n);
    }
  }
  void transform(bool inverse = false) {
    for (int i = 0; i < size; i++)
      if (rev[i] > i)
        std::swap(v[i], v[rev[i]]);
    for (int h = 1; h < size; h *= 2)
      for (int start = 0; start < size; start += 2 * h)
        for (int j = 0; j < h; j++) {
          auto w = roots[j * (size / (2 * h))];
          auto a = v[start + j],
               b = v[start + j + h] * (inverse ? std::conj(w) : w);
          v[start + j] = a + b;
          v[start + j + h] = a - b;
        }
  }
  void read(std::span<const float> x, int offset, int stride = 1) {
    for (int i = 0; i < size; i++) {
      int k = (offset + i) * stride;
      v[i] = k >= 0 && size_t(k) < x.size() ? x[k] * window[i] : 0.;
    }
    transform();
  }
};
std::vector<double> noise(const std::vector<float> &x, Fourier &fft) {
  int count = std::clamp(int(x.size()) / (fft.size / 2), 1, 240);
  std::vector<std::pair<double, int>> energy;
  for (int j = 0; j < count; j++) {
    int pos = int(int64_t(j) * std::max(0, int(x.size()) - fft.size) /
                  std::max(1, count - 1));
    double e = 0;
    for (int i = pos; i < std::min(pos + fft.size, int(x.size())); i += 4)
      e += double(x[i]) * x[i];
    energy.push_back({e, pos});
  }
  std::sort(energy.begin(), energy.end());
  auto bins = fft.size / 2 + 1;
  std::vector<double> profile(bins);
  int quiet = std::max(1, int(std::ceil(count * .15)));
  for (int j = 0; j < quiet; j++) {
    fft.read(x, energy[j].second);
    for (int k = 0; k < bins; k++)
      profile[k] += std::norm(fft.v[k]) / quiet;
  }
  return profile;
}
std::vector<float> spectrum(const std::vector<float> &x, int first, int last,
                            uint32_t rate, bool denoise, double amount,
                            double low, double high, const Cancel &cancel) {
  Fourier fft(denoise ? 1024 : 2048);
  auto profile = denoise ? noise(x, fft) : std::vector<double>{};
  auto out = x;
  std::fill(out.begin() + first, out.begin() + last, 0.f);
  int hop = fft.size / 4, bins = fft.size / 2 + 1;
  double minimum = std::pow(10., -amount / 20), width = double(rate) / fft.size;
  std::vector<double> previous(bins, 1.);
  for (int offset = first - fft.size + hop; offset < last; offset += hop) {
    checkCancelled(cancel);
    fft.read(x, offset);
    for (int j = 0; j < bins; j++) {
      double scale = 1;
      if (denoise) {
        double residual = 1 - 1.25 * profile[j] / (std::norm(fft.v[j]) + 1e-12);
        scale = .3 * previous[j] +
                .7 * std::sqrt(std::max(minimum * minimum, residual));
        previous[j] = scale;
      } else {
        double distance = std::max({0., low - j * width, j * width - high});
        scale = 1 - (1 - minimum) * std::max(0., 1 - distance / width);
      }
      fft.v[j] *= scale;
      if (j && j < bins - 1)
        fft.v[fft.size - j] *= scale;
    }
    fft.transform(true);
    for (int i = std::max(offset, first); i < std::min(offset + fft.size, last);
         i++)
      out[i] += float(fft.v[i - offset].real() * fft.window[i - offset] /
                      (fft.size * 1.5));
  }
  return out;
}
void hum(std::vector<float> &out, unsigned rate, double frequency,
         const Cancel &cancel) {
  for (int h = 1; h <= 5; h++) {
    double angle = 2 * pi * h * frequency / rate;
    double alpha = std::sin(angle) / (24 * h);
    double b0 = 1 / (1 + alpha), b1 = -2 * std::cos(angle) * b0,
           a2 = (1 - alpha) * b0;
    for (int dir : {1, -1}) {
      double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (int i = dir == 1 ? 0 : int(out.size()) - 1;
           i >= 0 && i < int(out.size()); i += dir) {
        if ((i & 65535) == 0)
          checkCancelled(cancel);
        double x = out[i], y = b0 * (x + x2) + b1 * (x1 - y1) - a2 * y2;
        out[i] = float(y);
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
      }
    }
  }
}
} // namespace
void repair(Audio &a, Range range, const QString &op, double amount, double low,
            double high, const Cancel &cancel) {
  auto n = int(a.frames());
  ensure(std::isfinite(range.start) && std::isfinite(range.end) &&
             range.end > range.start && range.start >= 0,
         "修复区间无效");
  ensure(std::isfinite(amount) && amount >= 0 && amount <= 96,
         "修复强度超出范围");
  int first = int(std::clamp(std::floor(range.start * a.rate), 0., double(n)));
  int last = int(std::clamp(std::ceil(range.end * a.rate), 0., double(n)));
  ensure(first < last, "请先选择要修复的区间");
  if (op == "spectral")
    ensure(low >= 0 && low < high && high <= a.rate * .5, "频率范围无效");
  for (unsigned c = 0; c < a.channels; c++) {
    std::vector<float> x(n);
    for (int i = 0; i < n; i++)
      x[i] = a.samples[i * a.channels + c];
    auto out = x;
    if (op == "declick") {
      for (int i = std::max(first, 3); i < std::min(n - 3, last); i++) {
        float center = .5f * (x[i - 1] + x[i + 1]);
        auto side = std::max(
            {std::abs(x[i - 3] - x[i - 2]), std::abs(x[i - 2] - x[i - 1]),
             std::abs(x[i + 1] - x[i + 2]), std::abs(x[i + 2] - x[i + 3]),
             .5f * std::abs(x[i - 1] - x[i + 1])});
        if (std::abs(x[i] - center) > std::max(.035f, 5 * side))
          out[i] = center;
      }
    } else if (op == "dehum50" || op == "dehum60")
      hum(out, a.rate, op == "dehum50" ? 50 : 60, cancel);
    else {
      ensure(op == "spectral" || op == "denoise", "修复方式无效");
      out = spectrum(x, first, last, a.rate, op == "denoise", amount, low, high,
                     cancel);
    }
    double feather =
        std::max(1., std::min(std::round(a.rate * .012), (last - first) / 4.));
    for (int i = first; i < last; i++) {
      double ratio = op == "declick"
                         ? 1.
                         : std::min({1., first ? (i - first) / feather : 1.,
                                     last < n ? (last - 1 - i) / feather : 1.});
      a.samples[i * a.channels + c] = float(x[i] + ratio * (out[i] - x[i]));
    }
  }
}
QImage spectrogram(const Audio &a, Range range, QSize resolution,
                   const Cancel &cancel) {
  const int w = resolution.width(), h = resolution.height();
  ensure(w > 0 && w <= 4096 && h > 0 && h <= 2048 && range.start >= 0 &&
             range.end <= double(a.frames()) / a.rate + .0001 &&
             range.length() > 0,
         "频谱显示范围无效");
  Fourier fft(2048);
  QImage image(w, h, QImage::Format_RGB32);
  std::vector<double> bins(h), energy(h);
  for (int y = 0; y < h; y++)
    bins[y] = 1024 * std::pow(100. / a.rate, double(y) / std::max(1, h - 1));
  for (int x = 0; x < w; x++) {
    checkCancelled(cancel);
    std::fill(energy.begin(), energy.end(), 0);
    int center = qRound(
        a.rate * (range.start + range.length() * x / std::max(1, w - 1)));
    for (int c = 0; c < a.channels; c++) {
      fft.read(std::span(a.samples).subspan(c), center - 1024, a.channels);
      for (int y = 0; y < h; y++) {
        int bin = int(bins[y]);
        double u = bins[y] - bin;
        energy[y] += (1 - u) * std::norm(fft.v[bin]) +
                     u * std::norm(fft.v[std::min(1024, bin + 1)]);
      }
    }
    for (int y = 0; y < h; y++) {
      double v =
          std::clamp(1 + 10 *
                             std::log10(std::max(1e-15, energy[y] / a.channels /
                                                            (512 * 512))) /
                             85.,
                     0., 1.);
      image.setPixel(x, y,
                     qRgb(int(15 + 237 * v * v), int(32 + 200 * v),
                          int(49 + 92 * std::sin(pi * v))));
    }
  }
  return image;
}
} // namespace yue
