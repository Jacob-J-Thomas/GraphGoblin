# Synthetic hands-free browser fixtures

These WAV files contain locally synthesized speech, not a person's recording. They were made on macOS with the listed `say` voices and converted to 16 kHz mono signed 16-bit PCM. The exact voice-renderer and conversion command lines were not retained, so the SHA-256 digests below identify the tested bytes. [ADR-0098](../../../../../docs/decisions/ADR-0098-local-goblin-hands-free.md) records the selected local `vosk-browser` 0.0.8 and `@echogarden/fvad-wasm` 0.2.0 runtime.

| File                | macOS `say` voice | Exact spoken text                                    | SHA-256                                                            |
| ------------------- | ----------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| `no-pause.wav`      | Alex              | Hey Goblin how many teaspoons are in a tablespoon?   | `54f1a26e3668d0c445e692d0f7a3135d1f5016436245ddd9500b949f1c556e43` |
| `Karen.wav`         | Karen             | Hey Goblin how many teaspoons are in a tablespoon?   | `5fa4a6d4fc01088b1138f97e6f61284641bf7e40410f7fc7b3614745ed1293b8` |
| `wake-only.wav`     | Daniel            | Hey Goblin                                           | `bab732beeec237e3a4dc33ec5014150b8a29f8eceaf95393e2965ee4046eec52` |
| `near-global.wav`   | Daniel            | Hey global how many teaspoons are in a tablespoon?   | `5d11e601567ec1d004a4b8f32b56c7c6ca2ab9ad28015de4b268a07994b60067` |
| `near-gobbling.wav` | Daniel            | Hey gobbling how many teaspoons are in a tablespoon? | `9311746265f60b88113e31763fe786de1448debd01f5708c2c77901911317079` |
| `near-the.wav`      | Daniel            | The Goblin how many teaspoons are in a tablespoon?   | `4cd8881a046cc7072dfdc835216d4fff3c87b4680e2513f2737e9a08ca6536fe` |

`goblin-hands-free.spec.ts` reads the `data` chunk (the source WAVs also have a `LIST` metadata chunk), then adds exactly 1 second of zero PCM before it and 15 seconds afterward using the canonical WAV header writer in that spec. Chromium receives the generated file through `--use-file-for-fake-audio-capture`; no physical or ambient microphone is opened. The normalizer and reply are labelled fake gateway fixtures. The local Vosk, fvad WASM, AudioWorklet, chat upload, API admission and browser service worker remain real.
