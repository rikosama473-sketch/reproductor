#!/usr/bin/env python3
"""Create deterministic, synthetic 16 kHz mono PCM16 fixtures for EffNet parity CI."""
import argparse
import math
import random
import struct
import wave
from pathlib import Path

SAMPLE_RATE = 16000


def write_pcm16(path, samples):
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = bytearray(len(samples) * 2)
    for index, sample in enumerate(samples):
        value = max(-1.0, min(1.0, float(sample)))
        quantized = max(-32768, min(32767, int(round(value * 32767.0))))
        struct.pack_into("<h", pcm, index * 2, quantized)
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(SAMPLE_RATE)
        output.writeframes(pcm)


def make_tone_sweep(sample_count):
    samples = []
    for index in range(sample_count):
        time = index / SAMPLE_RATE
        sweep_phase = 2.0 * math.pi * (90.0 * time + 0.5 * 420.0 * time * time)
        value = (
            0.20 * math.sin(2.0 * math.pi * 110.0 * time)
            + 0.16 * math.sin(2.0 * math.pi * 440.0 * time)
            + 0.12 * math.sin(2.0 * math.pi * 1750.0 * time)
            + 0.18 * math.sin(sweep_phase)
        )
        samples.append(value)
    return samples


def make_noise(sample_count):
    generator = random.Random(20261116)
    return [generator.uniform(-0.18, 0.18) for _ in range(sample_count)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args()
    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    fixtures = {
        "silence-1s.wav": [0.0] * SAMPLE_RATE,
        "tone-sweep-3s.wav": make_tone_sweep(SAMPLE_RATE * 3),
        "seeded-noise-2s.wav": make_noise(SAMPLE_RATE * 2)
    }
    for name, samples in fixtures.items():
        path = output_dir / name
        write_pcm16(path, samples)
        print("{}: {} samples at {} Hz".format(name, len(samples), SAMPLE_RATE))


if __name__ == "__main__":
    main()
