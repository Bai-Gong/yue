import { newAsset, newClip, newId, newProject, newTrack, type Asset, type Clip, type Project } from "./audio";

const sampleRate = 24_000;
const notes = [130.81, 164.81, 196, 261.63, 293.66, 261.63, 196, 164.81];
type Sound = "voice" | "music" | "ambience";

function makeSound(duration: number, kind: Sound, seed: number): AudioBuffer {
  const buffer = new AudioBuffer({ sampleRate, length: Math.round(duration * sampleRate), numberOfChannels: 1 });
  const data = buffer.getChannelData(0);
  let random = seed * 38661;
  let lowNoise = 0;
  let phase = 0;
  const fullTurn = 2 * Math.PI;
  for (let frame = 0; frame < data.length; frame++) {
    const time = frame / sampleRate;
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const noise = (random / 4_294_967_296) * 2 - 1;
    const fade = Math.min(1, time * 11, (duration - time) * 9);
    if (kind === "music") {
      const beat = time % 0.43;
      const note = notes[Math.floor(time / 0.43) % notes.length];
      data[frame] = fade * (0.28 * Math.sin(fullTurn * note * time) * Math.exp(-beat * 7) +
        0.16 * Math.sin(fullTurn * (note / 2) * time) * Math.exp(-beat * 4));
    } else if (kind === "ambience") {
      lowNoise = 0.93 * lowNoise + 0.07 * noise;
      const swell = 0.38 + 0.33 * Math.sin(time * 2.3) ** 2 + 0.22 * Math.sin(time * 8.1) ** 2;
      data[frame] = fade * swell * (0.65 * lowNoise + 0.12 * noise + 0.05 * Math.sin(fullTurn * 54.3 * time));
    } else {
      const phrase = 0.12 + Math.sin(time * 2.1 + seed) ** 2;
      const syllable = (time + 0.03 * Math.sin(time * 3.7)) % 0.173;
      const pulse = Math.min(1, Math.max(0, syllable) * 70) * Math.exp(-Math.max(0, syllable) * 14);
      phase += fullTurn * (111 + seed * 19 + 12 * Math.sin(time * 2.3) + 5 * Math.sin(time * 7)) / sampleRate;
      const voiced = 0.44 * Math.sin(phase) + 0.21 * Math.sin(2 * phase) + 0.11 * Math.sin(4 * phase);
      data[frame] = fade * phrase * pulse * (voiced + 0.22 * noise) * (0.42 + 0.55 * Math.sin(time * 10.8) ** 2);
    }
  }
  return buffer;
}

function excerpt(asset: Asset, label: string, start: number, offset: number, length: number, fadeIn = 0, fadeOut = 0): Clip {
  return { ...newClip(asset, start), label, offset, length, fadeIn, fadeOut };
}

export function createExample(): Project {
  const host = newAsset("主持人 · 夜访.wav", makeSound(38.4, "voice", 2));
  const guest = newAsset("嘉宾 · 水声调查.wav", makeSound(29.6, "voice", 4));
  const music = newAsset("过门 · 灯塔.flac", makeSound(18, "music", 5));
  const ambience = newAsset("环境 · 河堤.wav", makeSound(39.7, "ambience", 7));
  host.settings = { ...host.settings, eqEnabled: true, lowDb: -4, highDb: 1.8, compressorEnabled: true };
  const markers = [{ id: newId(), time: 2, name: "片头" }, { id: newId(), time: 15.3, name: "换麦克风" }, { id: newId(), time: 37.05, name: "结束语" }];
  host.markers = markers.map(marker => ({ ...marker, id: newId() }));
  const project = newProject();
  return {
    ...project,
    name: "河岸夜谈 EP.08",
    assets: [host, guest, music, ambience],
    markers,
    settings: { ...project.settings, outputDb: -3, envelope: [{ time: 10, gainDb: 0 }, { time: 16, gainDb: 1.5 }, { time: 25, gainDb: 1.5 }, { time: 28, gainDb: 0 }] },
    tracks: [
      { ...newTrack(0, "主持人"), clips: [excerpt(host, "主持人 · 开场", 0.4, 0, 9.2), excerpt(host, "主持人 · 旁白", 11.2, 9.5, 21.4, 0.25)] },
      { ...newTrack(1, "嘉宾"), gain: -2, clips: [excerpt(guest, "嘉宾 · 口述", 7.1, 0, 12.7), excerpt(guest, "嘉宾 · 结语", 21.1, 12.8, 13.3)] },
      { ...newTrack(2, "片头与过门"), gain: -13.5, pan: -0.08, clips: [excerpt(music, "灯塔 · 片头", 0.4, 0, 13.1, 0.25, 2.3), excerpt(music, "灯塔 · 淡出", 11.2, 5, 10.3, 2.3, 1.4)] },
      { ...newTrack(3, "河堤环境"), gain: -19, clips: [excerpt(ambience, "河堤环境声", 3.1, 0, 37.3, 0.5, 1.4)] },
    ],
  };
}
