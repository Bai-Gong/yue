#include "dsp.hpp"
#include <QJsonArray>
#include <cmath>
#include <numbers>
#include <numeric>
namespace yue {
namespace {
constexpr double pi = std::numbers::pi;
constexpr size_t limit = 128 * 1024 * 1024;
double gain(double db) { return std::pow(10., db / 20); }
double db(double value) {
  return value > 0 ? 20 * std::log10(value) : -INFINITY;
}
struct Filter {
  double b0, b1, b2, a1, a2, z1 = 0, z2 = 0;
  double apply(double x) {
    double y = x * b0 + z1;
    z1 = x * b1 - y * a1 + z2;
    z2 = x * b2 - y * a2;
    return y;
  }
};
Filter equalizer(int kind, double delta, double hz, unsigned rate) {
  const double a = std::pow(10., delta / 40.);
  double angle = 2 * pi * std::min(hz, .499 * rate) / rate;
  double c = std::cos(angle), s = std::sin(angle);
  double b0, b1, b2, a0, a1, a2;
  if (!kind) {
    double alpha = s * .5;
    a0 = 1 + alpha / a;
    a1 = -2 * c;
    a2 = 1 - alpha / a;
    b0 = 1 + alpha * a;
    b1 = -2 * c;
    b2 = 1 - alpha * a;
  } else {
    double t = std::sqrt(2 * a) * s;
    double p = a + 1, m = a - 1, d = kind * c;
    b0 = a * (p + m * d + t);
    b1 = -2 * kind * a * (m + p * d);
    b2 = a * (p + m * d - t);
    a0 = p - m * d + t;
    a1 = 2 * kind * (m - p * d);
    a2 = p - m * d - t;
  }
  return {b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0};
}
void equalize(Audio &a, const QJsonObject &s, const Cancel &cancel) {
  const auto n = a.frames();
  for (unsigned c = 0; c < a.channels; c++) {
    auto lo = equalizer(-1, s["lowDb"].toDouble(), 160, a.rate);
    auto mid = equalizer(0, s["midDb"].toDouble(), s["midFrequency"].toDouble(),
                         a.rate);
    auto hi = equalizer(1, s["highDb"].toDouble(), 5800, a.rate);
    for (size_t i = 0; i < n; i++) {
      if ((i & 65535) == 0)
        checkCancelled(cancel);
      auto &v = a.samples[i * a.channels + c];
      v = float(hi.apply(mid.apply(lo.apply(v))));
    }
  }
}
void compress(Audio &a, const QJsonObject &s, const Cancel &cancel) {
  double level = 0, threshold = s["thresholdDb"].toDouble(),
         slope = 1 - 1 / s["ratio"].toDouble();
  auto coeff = [&](double t) {
    return t > 0 ? std::exp(-1000 / (t * a.rate)) : 0.;
  };
  double attack = coeff(s["attackMs"].toDouble()),
         release = coeff(s["releaseMs"].toDouble());
  for (size_t i = 0; i < a.samples.size(); i += a.channels) {
    if ((i & 65535) == 0)
      checkCancelled(cancel);
    double peak = 0;
    for (unsigned c = 0; c < a.channels; c++)
      peak = std::max(peak, std::abs(double(a.samples[i + c])));
    double over = db(peak) - threshold;
    double target = over <= -6  ? 0
                    : over >= 6 ? over
                                : (over + 6) * (over + 6) / 24;
    double k = target > level ? attack : release;
    level = k * level + (1 - k) * target;
    auto f = float(gain(-level * slope));
    for (unsigned c = 0; c < a.channels; c++)
      a.samples[i + c] *= f;
  }
}
// Four damped feedback delays and two diffusers. The wet path is computed
// only from the source and starts from a reset state for every render.
void room(Audio &a, double decay, double wet, const Cancel &cancel) {
  const auto n = a.frames();
  struct Delay {
    std::vector<double> data;
    size_t pos = 0;
    double damping = 0, feedback = 0;
    double tick(double x, bool diffuse) {
      double d = data[pos];
      damping = .74 * d + .26 * damping;
      data[pos] = diffuse ? x + .5 * d : x + feedback * damping;
      if (++pos == data.size())
        pos = 0;
      return diffuse ? .75 * d - .5 * x : d;
    }
  };
  constexpr double seconds[] = {.0297, .0371, .0411, .0437, .005, .0017};
  for (unsigned c = 0; c < a.channels; c++) {
    Delay lines[6];
    for (unsigned j = 0; j < 6; j++) {
      double time = seconds[j] + (c % 2) * .00043;
      lines[j].feedback = std::pow(.001, time / decay);
      lines[j].data.resize(std::max(1, qRound(time * a.rate)));
    }
    for (size_t i = 0; i < n; i++) {
      if ((i & 65535) == 0)
        checkCancelled(cancel);
      auto &x = a.samples[i * a.channels + c];
      double sum = 0;
      for (int j = 0; j < 4; j++)
        sum += lines[j].tick(x, false);
      double y = lines[5].tick(lines[4].tick(sum * .25, true), true);
      x = float((1 - wet) * x + wet * y);
    }
  }
}
Audio convert(Audio a, uint32_t rate, uint16_t channels) {
  if (a.channels != channels)
    a = ye::remix(a, channels);
  if (a.rate != rate)
    a = ye::resample(a, rate);
  return a;
}
} // namespace
void process(Audio &a, const QJsonObject &s, double start, bool tail,
             const Cancel &cancel) {
  auto wet =
      s["reverbEnabled"].toBool() ? s["reverbMix"].toDouble() / 100. : 0.;
  auto decay = s["reverbDecaySeconds"].toDouble();
  bool compressor = s["compressorEnabled"].toBool();
  if (tail) {
    size_t n = a.frames() +
               size_t(std::ceil(
                   ((wet > 0 ? decay : 0) + (compressor ? .01 : 0)) * a.rate));
    ensure(n <= limit / a.channels, "添加效果尾音后超出工作区上限");
    a.samples.resize(n * a.channels);
  }
  if (s["eqEnabled"].toBool())
    equalize(a, s, cancel);
  if (compressor)
    compress(a, s, cancel);
  if (wet > 0)
    room(a, decay, wet, cancel);
  double trim = gain(s["outputDb"].toDouble());
  std::vector<std::pair<double, double>> env;
  for (auto v : s["envelope"].toArray()) {
    auto point = v.toObject();
    env.emplace_back(point["time"].toDouble(),
                     gain(point["gainDb"].toDouble()));
  }
  if (trim == 1 && env.empty())
    return;
  size_t j = 0;
  double previous = 0, level = 1;
  auto n = a.frames();
  for (size_t i = 0; i < n; i++) {
    if ((i & 65535) == 0)
      checkCancelled(cancel);
    double t = start + double(i) / a.rate;
    while (j < env.size() && env[j].first <= t) {
      previous = env[j].first;
      level = env[j].second;
      j++;
    }
    double g = level;
    if (j < env.size())
      g += (env[j].second - level) * (t - previous) / (env[j].first - previous);
    for (unsigned c = 0; c < a.channels; c++)
      a.samples[i * a.channels + c] *= float(g * trim);
  }
}
Audio render(const Project &p, int asset, Range range, uint32_t rate,
             uint16_t channels, const Cancel &cancel) {
  ensure(std::isfinite(range.start) && std::isfinite(range.end) &&
             range.start >= 0 && range.length() > 0,
         "请先选择有声音的区间");
  ensure(rate >= 7350 && rate <= 384000 && (channels == 1 || channels == 2),
         "输出格式无效");
  checkCancelled(cancel);
  if (asset >= 0) {
    ensure(asset < p.assets.size(), "请选择音频素材");
    auto &a = p.assets[asset];
    auto pcm = convert(slice(a.source->audio, range), rate, channels);
    process(pcm, a.settings, range.start, true, cancel);
    return pcm;
  }
  auto length = std::max(1., std::round(range.length() * rate));
  ensure(length <= limit / 2, "混缩长度超过工作区限制，请缩小导出区间");
  size_t frames = size_t(length);
  Audio mix{rate, 2, std::vector<float>(frames * 2)};
  bool solo = std::any_of(p.tracks.begin(), p.tracks.end(),
                          [](auto &t) { return t.solo && !t.mute; });
  for (auto &t : p.tracks) {
    if (t.mute || (solo && !t.solo))
      continue;
    auto level = gain(t.gain);
    for (auto &c : t.clips) {
      checkCancelled(cancel);
      auto first = std::max(range.start, c.start),
           last = std::min(range.end, c.end());
      auto *a = p.find(c.asset);
      if (!a || last <= first)
        continue;
      const auto &src = a->source->audio;
      auto start = c.offset + (first - c.start);
      if (std::round(start * src.rate) >=
          std::round((start + last - first) * src.rate))
        continue;
      auto samples = convert(slice(src, {start, start + (last - first)}), rate,
                             std::min<uint16_t>(2, src.channels));
      process(samples, a->settings, start, false, cancel);
      size_t pos =
          std::min(frames, size_t(std::round((first - range.start) * rate)));
      auto n = std::min(samples.frames(), frames - pos);
      double angle = (t.pan + 1) * pi / 4;
      const bool mono = samples.channels == 1;
      if (!mono)
        angle = pi * .5 * (t.pan < 0 ? t.pan + 1 : t.pan);
      double left = std::cos(angle), right = std::sin(angle);
      for (size_t i = 0; i < n; i++) {
        if ((i & 65535) == 0)
          checkCancelled(cancel);
        double at = first - c.start + double(i) / rate;
        double fade = std::max(
            0., std::min({1., c.fadeIn > 0 ? at / c.fadeIn : 1.,
                          c.fadeOut > 0 ? (c.length - at) / c.fadeOut : 1.}));
        auto l = samples.samples[i * samples.channels],
             r = mono ? l : samples.samples[i * 2 + 1];
        auto outL = mono ? l * left : t.pan < 0 ? l + r * left : l * left;
        auto outR = mono ? r * right : t.pan < 0 ? r * right : r + l * right;
        mix.samples[(pos + i) * 2] += float(outL * level * fade);
        mix.samples[(pos + i) * 2 + 1] += float(outR * level * fade);
      }
    }
  }
  process(mix, p.settings, range.start, true, cancel);
  return channels == 2 ? std::move(mix) : ye::remix(mix, 1);
}
namespace {
// Four polyphase FIR branches, shared numerical reference with loudness.ts.
constexpr int coefficients[4][12] = {
    {28, 180, -322, 544, -974, 2250, 15928, -1676, 780, -436, 244, -136},
    {-478, 480, -848, 1460, -2728, 7620, 12776, -3282, 1664, -954, 542, -310},
    {-310, 542, -954, 1664, -3282, 12776, 7620, -2728, 1460, -848, 480, -478},
    {-136, 244, -436, 780, -1676, 15928, 2250, -974, 544, -322, 180, 28}};
const auto edgePhases = [] {
  std::array<std::array<double, 33>, 3> result;
  for (int i = 0; i < 3; i++) {
    double total = 0;
    for (int j = 0; j < 33; j++) {
      double x = j - 16 - .25 * (i + 1), p = pi * x / 17;
      auto w = .42 + .5 * std::cos(p) + .08 * std::cos(2 * p);
      result[i][j] = std::sin(pi * .97 * x) / (pi * x) * w;
      total += result[i][j];
    }
    for (auto &v : result[i])
      v /= total;
  }
  return result;
}();
double truePeak(const Audio &a, double peak, const Cancel &cancel) {
  const auto n = int64_t(a.frames());
  if (peak == 0)
    return 0;
  for (unsigned c = 0; c < a.channels; c++) {
    if (n > 32) {
      for (auto start : {int64_t(0), n - 16})
        for (auto i = start; i < std::min(n - 1, start + 16); i++) {
          for (auto &phase : edgePhases) {
            double sum = 0;
            for (int tap = 0; tap < 33; tap++) {
              auto j = i + tap - 16;
              j = j < 0 ? -j : j >= n ? 2 * (n - 1) - j : j;
              sum += phase[tap] * a.samples[size_t(j) * a.channels + c];
            }
            peak = std::max(peak, std::abs(sum));
          }
        }
    }
    for (int64_t i = -11; i < n; i++) {
      if ((i & 65535) == 0)
        checkCancelled(cancel);
      for (auto &kernel : coefficients) {
        double sum = 0;
        for (int k = 0; k < 12; k++)
          if (i + k >= 0 && i + k < n)
            sum +=
                kernel[k] * double(a.samples[size_t(i + k) * a.channels + c]);
        peak = std::max(peak, std::abs(sum / 16384.));
      }
    }
  }
  return peak;
}
double gated(const std::vector<double> &e, double threshold) {
  double sum = 0;
  size_t count = 0;
  for (auto x : e)
    if (x > threshold) {
      sum += x;
      count++;
    }
  return count ? sum / double(count) : 0;
}
double lufs(double e) { return e > 0 ? -.691 + 10 * std::log10(e) : -INFINITY; }
} // namespace
Meters measure(const Audio &a, const Cancel &cancel) {
  const auto n = a.frames();
  ensure(n && a.rate >= 7350, "没有可分析的音频");
  auto step = std::max<size_t>(1, (a.rate + 5) / 10);
  std::vector<double> energy(n / step);
  double k = std::tan(pi * 1681.974450955533 / a.rate), q = .7071752369554196;
  double high = gain(3.999843853973347),
         band = std::pow(high, .4996667741545416), d = 1 + k / q + k * k;
  double cutoff = std::tan(pi * 38.13547087602444 / a.rate),
         pole = cutoff / .5003270373238773, base = 1 + pole + cutoff * cutoff;
  double partial = 0, squares = 0, peak = 0;
  for (unsigned c = 0; c < a.channels; c++) {
    auto weight = (a.channels == 6 && c == 3) ? 0.
                  : (a.channels >= 4 && a.channels <= 6 && c + 2 >= a.channels)
                      ? 1.41
                      : 1.;
    Filter shelf{(high + band * k / q + k * k) / d, 2 * (k * k - high) / d,
                 (high - band * k / q + k * k) / d, 2 * (k * k - 1) / d,
                 (1 - k / q + k * k) / d};
    Filter hp{1, -2, 1, 2 * (cutoff * cutoff - 1) / base,
              (1 - pole + cutoff * cutoff) / base};
    double sum = 0;
    for (size_t i = 0; i < n; i++) {
      if ((i & 65535) == 0)
        checkCancelled(cancel);
      double x = a.samples[i * a.channels + c];
      ensure(std::isfinite(x), "电平分析遇到无效样本");
      squares += x * x;
      peak = std::max(peak, std::abs(x));
      double y = hp.apply(shelf.apply(x));
      sum += y * y;
      if ((i + 1) % step == 0) {
        energy[i / step] += sum * weight;
        sum = 0;
      }
    }
    partial += sum * weight;
  }
  auto moving = [&](size_t width) {
    std::vector<double> out;
    double sum = 0;
    for (size_t i = 0; i < energy.size(); i++) {
      sum += energy[i] - (i >= width ? energy[i - width] : 0.);
      if (i + 1 >= width)
        out.push_back(std::max(0., sum) / double(width * step));
    }
    return out;
  };
  auto blocks = moving(4);
  bool brief = blocks.empty();
  if (brief)
    blocks.push_back(std::accumulate(energy.begin(), energy.end(), partial) /
                     n);
  const double floor = std::pow(10., (-70 + .691) / 10);
  auto average = gated(blocks, std::max(floor, gated(blocks, floor) / 10));
  auto range = moving(30);
  double spread = NAN;
  double threshold = std::max(floor, gated(range, floor) / 100);
  std::erase_if(range, [&](double v) { return v <= threshold; });
  if (range.size() >= 2) {
    std::sort(range.begin(), range.end());
    auto percentile = [&](double p) {
      return lufs(range[size_t(std::round((range.size() - 1) * p))]);
    };
    spread = percentile(.95) - percentile(.1);
  }
  return {db(peak),
          db(std::sqrt(squares / a.samples.size())),
          db(truePeak(a, peak, cancel)),
          lufs(average),
          lufs(*std::max_element(blocks.begin(), blocks.end())),
          spread,
          brief};
}
double matchedOutput(const Meters &m, double target, double current,
                     double ceiling) {
  ensure(std::isfinite(m.truePeak) && std::isfinite(m.integrated) &&
             std::isfinite(target) && std::isfinite(current) &&
             std::isfinite(ceiling),
         "静音素材无法对齐响度");
  return std::clamp(current +
                        std::min(target - m.integrated, ceiling - m.truePeak),
                    -60., 36.);
}
QVariantMap Meters::values() const {
  auto f = [](double x) {
    return std::isfinite(x) ? QString::number(x, 'f', 1)
           : std::isnan(x)  ? QString("—")
                            : QString("−∞");
  };
  return {{"peak", f(peak)},           {"rms", f(rms)},
          {"truePeak", f(truePeak)},   {"lufs", f(integrated)},
          {"momentary", f(momentary)}, {"lra", f(range)},
          {"brief", shortClip}};
}
} // namespace yue
