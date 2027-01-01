# ADR-0098 - Device-local Goblin hands-free requests

Date: 2026-12-30. Status: Accepted product direction under the owner's approved delivery handoff
for [#902](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/902). This records the selected
implementation boundary. Runtime qualification, independent QA, review, CI, merge, deployment and
actual Raspberry Pi acceptance remain separate evidence; this ADR claims none of them complete.
It extends [ADR-0065](ADR-0065-native-chat-system-loops-and-device-pairing.md) and preserves
[ADR-0094](ADR-0094-configured-off-turn-dictation.md).

## Context

The kitchen Goblin must accept a spoken question while a recipe remains visible, without Record,
Done or Send. After an explicit local opt-in, the client listens for “Hey Goblin”, finds the
request's speech boundaries, sends one request-only voice message through the current paired
chat workflow, shows its reply and returns to local standby. A wake phrase alone creates no
upload, turn or run. Local Whisper on the gateway remains the request transcription route where
configured; local wake recognition does not replace it.

The existing manual recorder already creates bounded canonical WAV, protects unsent drafts from
PWA updates, and shares upload/admission identities with read-only recovery after an unknown
acknowledgement. Starting a second recorder after a wake would lose immediate request speech.
Submitting a detector's partial text or filtering wake words after gateway transcription would
send standby audio across the privacy boundary.

## Decision

### Consent and microphone ownership

Hands-free is available only to a paired Goblin client. It is off and muted by default. Enable
and Resume are explicit actions, separate from microphone setup. Persist only device-local
`enabled`, deliberate `muted` and silence interval preferences, keyed to the paired device ID;
store no credential, conversation, samples or recognition text in that preference. Deliberate
mute survives restart. Each new or reloaded page starts locally paused even when saved
preferences are enabled and unmuted, with an immediately available Resume action explaining
that it starts listening in this tab. No AudioContext, recognizer/model instance or microphone
capture starts before this local gesture. Saved mute remains muted and default-off remains off.
Within the same page, an exact successful request and reply may rearm automatically without a
new gesture. Unavailable preference storage fails closed.

Setup, manual recording, dictation and hands-free share the microphone lease. An exclusive Web
Lock extends ownership across tabs on the same origin, including a pending permission request;
hands-free requires this arbitration. Never steal another capture. Disable, mute, sign-out,
revocation, device or track loss, audio interruption, page termination and capture-identity change
stop capture, release resources and invalidate stale work. Media playback in Goblin suppresses
wake capture so the client cannot answer its own output.

### Local recognition and request boundaries

Keep the recognizer and voice activity detector in the client: `vosk-browser` 0.0.8 with the
Vosk small English `vosk-model-small-en-us-0.15` model, and WebRTC VAD through
`@echogarden/fvad-wasm` 0.2.0. Serve versioned static assets from the gateway's Goblin build and precache the complete public
model (about 40 MiB) and runtime files in the Goblin service-worker scope;
there is no CDN, cloud detector, browser SpeechRecognition fallback, new companion service or
new gateway speech endpoint. The [layers diagram](../diagrams/02-layers.drawio.svg) shows the
AudioWorklet and recognition worker boundary. The runtime, model provenance, complete bundled
notices, integrity and any narrowly reviewed licence exception belong in the
[licence ledger](../research/licenses.md).

An ongoing AudioWorklet supplies ordered mono PCM to a bounded capture core and the local
engine. The core uses sample indexes, generation and candidate IDs. It retains bounded standby
pre-roll in volatile memory, erases unused samples and fixes device, credential and conversation
identity for each capture. Recognition text is transient within the local engine and is neither
persisted nor logged; the core receives numeric boundaries only. Origin-local extracted-model
storage is a model cache, not a recording or transcript store.

A constrained “Hey Goblin” candidate is tentative. Require aligned final `hey`/`goblin` in the
constrained recognizer, a corresponding full-vocabulary `goblin`, and a distinct positive-duration
request word after its end before a clip can leave the core. The two recognizers share one model
and are correlated views, not independent detectors. Cut PCM at the verified full `goblin` end,
including when the request has no pause. Missing, contradictory, stale or out-of-buffer alignment
is discarded locally. A partial text callback, callback arrival time or VAD hangover is never a
phrase boundary or proof of a request. Wake-only and no-speech timeout send nothing.

Only the constrained recognizer hears standby audio. When it reports a candidate, the engine
replays audio from a bounded volatile buffer to the full-vocabulary recognizer, starting two seconds
before the wake was recognized, or before the phrase itself when only a final result revealed it. It
then streams live audio there until the capture is reset. The constrained recognizer hears half a
second more, is finalized and rests until that reset. The conjunctive proof above is unchanged.

A candidate is rejected when its constrained final contains no wake phrase, when a full-vocabulary
final covers the phrase without agreeing, or when a full-vocabulary partial has heard a further
second of speech without “goblin”. Only finals can accept a wake; a partial can only dismiss one.
Rejection returns to standby from the end of the disproved phrase, or at most eight seconds back,
and replays the retained audio, so a real wake spoken meanwhile is still heard. The full recognizer
receives work two chunks at a time; an abandoned capture's remaining audio is withdrawn.

One full-vocabulary recognizer is kept for the engine's lifetime, because its search graph is
composed lazily and a new instance decodes speech about three times slower. Ending a capture
finalizes its utterance and displaces the decoded audio with silence; its words never reach a later
capture. Standby recognition may lag live audio by at most ten seconds before the client stops and reports
that the device cannot keep up. Verification has the same bound on live audio, not counting the
replay that starts it; the candidate's audio is retained throughout. Volatile pre-roll is twelve seconds so that a wake reported that
late still has its audio. A final recognition that misses its ten-second deadline is reported the
same way.

### Speech endpoint and one handoff

A WebRTC VAD verdict alone never counts as speech. In a real kitchen the VAD marked frames in every
second of background noise, so the silence interval kept restarting and requests were not sent.
Speech needs 120 ms of VAD-positive sound within 250 ms, at a level close enough to the talker's.
Detected speech lasts up to 230 ms past the last sound, which keeps a fading ending.

Sound up to 13 dB below the talker is speech and sound more than 22 dB below is not. Between the
two, the sound heard in the ten seconds before the wake phrase decides: speech must exceed its usual
peaks by 6 dB. When those peaks are within 12 dB of the talker they are probably the talker's own
words, so the quietest sound among them is used instead. A fixed margin of 13 dB was tried first and
rejected, because browser gain and noise processing exaggerate level differences: a question asked
6 to 10 dB below the wake phrase was cut short and sent. With less than half a second of earlier
sound the margin is 22 dB. Steady noise can be told apart closer to the talker: speech must also
exceed the noise floor before the phrase by 3 dB, up to 6 dB below the talker.

While a request is open, the talker's level is the level at which the wake phrase was said. It and
the background are measured again over the last 0.6 seconds before the end of “goblin” when the
constrained final places it, because that recognizer can place “hey” seconds early in steady noise.
For the same reason a phrase reaches back at most 1.5 seconds from its end. The levels stay
fixed otherwise, so a crash cannot hide the talker, a television cannot become speech while the
silence interval runs, and a long even request cannot become its own background. In standby the
talker's level follows recent sound and falls by 1 dB per second, and speech must be 5 dB above the
room's steady sound. Only numeric levels are kept, for at most a minute, in memory.

Before the full recognizer, sound below the same limit, without the steady-noise rule, is replaced
with silence, except in the phrase itself. Otherwise a quieter television merges with the phrase,
and because it never pauses the recognizer never returns the final that proves the request. The
constrained recognizer and the uploaded audio are not altered.

The limits favor keeping a request open over cutting it. A television can keep the request open until
**Send request now** or the recording limit, or add a few seconds to the clip, when it is close to the
talker's level, starts only after the wake phrase, or plays while the talker was already speaking
before the phrase. A question more than about 13 dB below the wake phrase can still be cut when a
television or conversation preceded it.

When a pause follows the wake phrase, the constrained final can place the end of “goblin” late. The
second measurement then includes the pause, so a later end never lowers the level of the same phrase.
Without that rule, a wake phrase said alone could take a television as its request and send it. An
earlier end can lower the level, because the first measurement may include a louder start of the
request.

These cases are known and not yet handled:

- When nobody speaks after the wake phrase, browser gain control can raise a television to within
  about 10 dB of the talker. It then counts as the talker and holds the wake open until **Cancel
  request**, **Send request now** or the recording limit.
- When only the constrained final reveals the wake, there is no first measurement to keep, so a late
  end of “goblin” still measures the phrase too quiet.
- A word of a television directly after the wake phrase can be sent as a clip of about a quarter of a
  second.
- A wake phrase within about half a second of listening starting has no earlier sound to compare with,
  so a television that is already playing can keep that request open.

The default silence interval is 2.5 seconds and is adjustable independently of any future
follow-up window. Keep the wake wait separate: until lexical request proof, five seconds
without detected speech abandons the wake; the shorter request-silence setting never ends a
wake-only candidate. Measure that inactivity in canonical PCM from the later of candidate
observation or the most recent detected speech, and only through audio that recognition has
finished processing, so slow verification is never mistaken for silence. Ongoing unrecognized voice or noise
classified as speech can extend the wait within the overall bounded capture. Final ASR has a
ten-second deadline. After request speech, show pending send. Speech
resuming during automatic silence finalization cancels it and continues the same clip, but only
within half a second of audio past the silence limit. A longer silence fixes the request's end
even when recognition proves the wake later, so a slow device never adds what is said afterwards. Send
request now and Cancel request recording remain explicit controls. Manual Send fixes its
endpoint at the acknowledged worklet flush, preserves the final frames through that boundary
and releases the microphone while final aligned recognition finishes. Speech arriving after
that endpoint cannot extend the manual clip or leave it waiting indefinitely. Finalization
requires the flush acknowledgement and final aligned request evidence before releasing one
trimmed PCM16 payload. Respect the existing 120-second and byte bounds; never send empty or
unverified PCM.

Import that payload into the current canonical recorder before using the existing
`AudioDraftUpload` and `ChatController` submission path. Publish the dirty draft before an
update can activate. Read current readiness, draft, recorder, upload, recovery and chat state at
handoff; recheck the fixed identity. A timer racing manual Send can produce only one handoff.
Changed identity or eligibility never silently redirects a recording to another chat. The
ordinary upload ID, body digest and request ID remain the network identities. Unknown
acknowledgements use read-only status recovery and never automatic replay. A confirmed handoff
may return to standby after the successful turn and reply; uncertain or failed work requires
explicit recovery.

### Existing client and gateway behavior

Keep text, manual voice, editable dictation with explicit Send, pairing, recipe content, local
microphone choice and room defaults. Request audio follows the existing configured transcription,
normalizer, retention, admission and workflow rules. This change adds no API, controller or queue
contract and no loop rewrite. Browser tab and installed Goblin PWA use the same capture core.
Kiosk delivery [#899](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/899), native packaging,
new speech synthesis and broader voice tickets remain outside #902.

## Consequences and qualification limits

Local model assets add a substantial first download and model memory cost. Static-asset caching
and extracted-model reuse require separate cold, warm and offline checks; cached model success
does not establish an installed PWA can start offline. Disconnected chat cannot submit a request.
A recognizer word end is an acoustic estimate. Immediate “Goblin how…” and “Goblin turn…” trials
must inspect submitted PCM and local Whisper output for both wake exclusion and clipped words.

Hands-free does not deliberately stop on a hidden document; it keeps local standby while the
browser permits ongoing audio. Browser or OS suspension, microphone permission and device
behavior can interrupt it, requiring Resume. Actual Pi foreground, recipe-visible, background,
visibility-change and timed-soak evidence are mandatory. Mac synthetic browser fixtures establish
only their measured browser behavior and cannot qualify Raspberry Pi CPU, memory, microphone,
wake accuracy, noise rejection or background continuity. If supported PWA remedies cannot meet
the requirement, measured evidence and owner agreement precede a different runtime or reduced
scope. See the [acceptance matrix](../10-testing-and-quality.md#local-goblin-hands-free-902).

## Amendment, 2026-12-31: Raspberry Pi 4 throughput

The first merged version ran both recognizers over all standby audio and recreated both at every
reset. On a Raspberry Pi 4 Model B with Chromium 152 that needed 1.95 s of processing per second of
speech, so its 3.2-second input queue overflowed during the first spoken request. The full
recognizer alone needed 1.69 s per second when newly created and 0.63 s when the same instance
decoded the same clip again; the constrained recognizer needed 0.46 s. Lowering the model's search
limits from 3000 to 300 active states saved only about 12% and is not used. These are single synthetic-clip
measurements under the device's normal background load, not microphone or wake-accuracy evidence.

Independent QA found no loss of strictness from reuse. A synthetic “Hey gobbling” clip decoded at 24
start offsets was accepted at three by a new recognizer and at three by a reused one. Individual
results depend on the start offset and can vary with the recognizer's history. The engine before
this change also accepted the clip at some offsets: this small model separates the two phrases
imperfectly.
