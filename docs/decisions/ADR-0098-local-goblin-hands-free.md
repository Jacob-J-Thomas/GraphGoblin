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

One recognizer, constrained to “hey goblin” or unknown, hears standby audio. A partial result only
makes a tentative candidate, which retains audio locally. Half a second later the recognizer is
finalized, and only an adjacent `hey` and `goblin` in that final result verifies the wake. “Goblin”
must last 0.3 seconds, follow within 0.06 seconds and have a confidence of 0.9. The recognizer then
rests until the capture ends. The phrase reaches back at most 1.5 seconds from the end of “goblin”,
because the recognizer can place “hey” seconds early in steady noise. Cut PCM at the verified end
of “goblin”, including when the request has no pause. A missing, stale or out-of-buffer phrase is
discarded locally.

A final without the phrase rejects the candidate. Standby resumes from the false partial, or at most
eight seconds back, and replays the retained audio, so a real wake spoken meanwhile is still heard.
Recognition may lag live audio by at most ten seconds before the client stops and reports that the
device cannot keep up. Volatile pre-roll is twelve seconds so that a wake reported that late still
has its audio. A final recognition that misses its ten-second deadline is reported the same way.

No second recognizer confirms the wake; the [amendment of 2027-01-01](#amendment-2027-01-01-one-recognizer-and-a-level-endpoint)
records why. The cost is that a phrase which sounds very close to the wake, such as “hey gobbling”,
is usually accepted, and the speech after it is then sent as a request. Long continuous speech close to the
microphone can also contain a false wake; the
[QA packet](../qa/2027-01-01-pi-real-voice/README.md) has the measured rate.

### Speech endpoint and one handoff

The start and end of a request are judged from sound level and the voice detector alone, so a request
ends as quickly on a Raspberry Pi as anywhere else. Recognition takes no part once the wake is
verified. A WebRTC VAD verdict alone never counts as the talker: in a real kitchen it marks frames in
every second of background noise.

The talker's level is the level that the loudest 0.18 seconds of the 0.6 seconds before the end of
“goblin” reach, so a click cannot set it. A 10 ms frame is the talker when the voice detector marks it
and it is no more than 9 dB below that level. When the ten seconds before the phrase were nearly
silent, with 90% of them more than 24 dB below it, 16 dB is allowed, so a question asked softly in a
quiet room is heard.

- A request starts when half of a 0.3-second span is the talker.
- It ends when less than a fifth of the silence interval is, so about 2 seconds after the talker
  stops with the 2.5-second default. Any single burst must not restart the interval, because a
  television reaches the talker's level in short bursts.
- The clip ends 0.2 seconds after the last word: 0.1 seconds of the talker without a gap longer than
  a quarter of a second. It may keep a word of the television. A last word shorter or softer than
  that is taken for a burst and dropped.

The level stays fixed while the request is open. Only numeric levels are kept, for at most 90 seconds,
in memory, and they describe the same room across standby maintenance.

These limits are known:

- A television or another person within 9 dB of the talker, and nearly as continuous, keeps the request
  open until it pauses, **Send request now** or the 120-second limit, and is part of the clip.
- A question more than 9 dB softer than the wake phrase is missed or cut short unless the room was
  quiet. **Send request now** still sends it.
- Silence on both sides of a short word adds up. After a pause of more than about 1.5 seconds, or two of
  about one second around the word, the request can end a quarter of a second or more after it and lose
  what follows. A longer silence setting helps people who pause. Waiting 0.6 seconds or longer after every word was tried:
  with the television on and the talker far away, it kept the request open 9 seconds longer.
- Loud bursts that recur more often than every quarter of a second keep the request open.
- A wake phrase alone can take loud speech that follows within five seconds as its request.

The default silence interval is 2.5 seconds and is adjustable independently of any future
follow-up window. Keep the wake wait separate: without a request, five seconds
after the wake was observed abandon it, whatever else is heard; the shorter request-silence setting
never ends a wake-only candidate. Count that wait in canonical PCM, and only through audio that
recognition has finished processing. After request speech, show pending send. Speech that resumes
before the request has ended continues the same clip. After that its end is fixed,
and nothing said afterwards is added while the clip is finalized. Send
request now and Cancel request recording remain explicit controls. Manual Send fixes its
endpoint at the acknowledged worklet flush, preserves the final frames through that boundary
and releases the microphone while wake verification finishes. It is the talker's own statement that
there is a request, so a request too soft for the endpoint is sent if the voice detector heard speech
0.3 seconds or more past the phrase. Finalization
requires the flush acknowledgement, a verified wake and a request before releasing one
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

## Amendment, 2027-01-01: one recognizer and a level endpoint

Earlier versions asked a full-vocabulary recognizer to confirm each wake and to prove each request
with a recognized word. They were qualified with synthetic voices. On the kitchen Raspberry Pi 4 with
its real microphone the owner's requests were never sent by themselves, so the owner consented to
eighteen short recordings, played back through the real engine. They stay on that device, are not in
this repository and are deleted after this change merges.

- The full recognizer rejected the wake in every one of the first eleven recordings that ran long
  enough, with the television on or off. It heard “he got one” or “he gobbled up”. The constrained
  recognizer placed the phrase correctly in all eleven.
- With that veto removed, request proof still took about nine seconds after the talker stopped, and
  never arrived in some recordings with a television.
- The previous endpoint restarted the silence interval on any 0.12-second burst. The peaks of the
  television were only 8 to 10 dB below the talker, in the raw microphone signal as well.

Alternatives were measured against the same recordings. Waiting for the whole interval after every
word held requests open for television speech, one of them until 28.6 seconds instead of 5.6. Adding near words to the
constrained grammar made it miss a real wake. A share other than a fifth of the interval sent fewer of
the requests or cut them. An 8 dB margin sent a softly asked question only when the phrase end was
placed exactly; 10 dB kept more requests open for the television.

The checks on “goblin” come from the false wakes in an hour of public audiobook speech. Each was unsure,
under 0.25 seconds or separated from “hey”. In every real recording the word had full confidence, lasted
0.39 seconds or more and followed directly. The QA packet for this change holds the results, including a later set
of recordings that the rules were not tuned on.

The amendment of 2026-12-31 describes the two-recognizer design that this one replaces.
