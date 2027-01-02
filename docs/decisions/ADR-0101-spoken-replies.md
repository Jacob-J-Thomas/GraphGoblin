# ADR-0101 - Spoken replies to voice requests

Date: 2027-01-01. Status: Accepted under the owner's decisions in
[#681](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/681) (gateway speech) and
[#722](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/722) (client playback). The choice of
the macOS engine is this delivery's and is called out for the owner below. Review, QA, CI and merge
are separate evidence, recorded in the [QA packet](../qa/2027-01-01-spoken-replies/README.md).

## Context

A hands-free request ([ADR-0098](ADR-0098-local-goblin-hands-free.md)) got its answer as text only,
so the talker had to walk to the screen. The owner had already decided that the gateway makes the
speech, with a local engine by default and a cloud engine only when configured; that a voice
request gets a spoken reply and a typed one text only; and that the text is the record while the
audio is transient, with no saved clip, replay or automatic switch to another engine.

## Decision

### Engine

The gateway uses `/usr/bin/say`, the speech that is part of macOS, in the voice its owner selected in
System Settings. It adds no package, model, download, licence, account or network request. Text goes
through standard input, never an argument, and the child process gets no gateway environment. It runs
for at most 60 seconds.

On any other system there is no engine every installation already has, so the route answers
`SPEECH_UNAVAILABLE` and the text reply stands. Choosing an engine or cloud provider for those
gateways, or a better voice than the built-in one, is a later decision with its own dependency
review (#720). `SpeechEngine` is the seam for it.

### Gateway

`POST /chat/turns/:id/speech` returns the reply of one succeeded turn as WAV, to the audience that
can already read the turn. It does not change the turn, its run or the reply contract, so a loop needs
no change and its failure cannot fail the reply. The engine must write a file: it goes in a private
directory under the data directory, is deleted before the response is sent, and the directory is
removed when the gateway starts. Closing the request or the gateway stops the engine.
A device can have one reply spoken at a time, the gateway four, and a device can ask 20 times a
minute.

Only words are spoken. Markdown marks, links' addresses, emoji and code blocks are not read, and a code
block is announced as being on screen. Speech stops at a sentence near 4,000 characters, about five
minutes, and says that the rest is on screen. Square brackets are removed, so a reply cannot carry a
macOS embedded speech command.

### Client

Paired Goblin devices speak the reply to a voice request, by hand or hands-free. Typed messages,
submitted dictation and owner Chat stay silent, and nothing is spoken when a conversation is opened
or reloaded. The choice **Speak replies to voice requests** is kept per device and is on by default,
because a voice request is the consent the owner decided on.

The clip plays from a temporary element in the page. Hands-free already stops listening while the page
plays media, so Goblin does not hear itself, and it listens again only after the reply was heard,
stopped or could not be spoken. Muting, a manual recording, another conversation and leaving the page
stop it; **Stop speaking** stops it and keeps hands-free on. The blob is released when it ends.

A failure is a notice beside the kept text. A gateway without an engine is not a failure of the reply:
the option says so instead.

## Consequences

- Spoken replies need a gateway on a Mac. Nothing is offered in its place elsewhere.
- Speech starts once the whole reply exists and has been synthesized; it is not streamed.
- #681 also allows an explicit instruction in one request to override this, such as “answer aloud” typed
  or “text only” spoken. That is not built; the device option is the only control.
- #681 asks for the specific engine to be qualified under #720, which is open: model and dependency
  review, gateway resource use, delay from generation to playback and cleanup. `say` brings no model
  or dependency, but no such measurements exist for it. The owner is asked to accept it without them.
- When the acknowledgement of a hands-free request is lost, hands-free pauses and the reply found later is
  shown but not spoken (#923).
- Talking over a reply does not interrupt it (#706), and a follow-up needs the wake phrase (#682).
- The gateway owner's system voice is the voice for every device. There is no setting for it here.
