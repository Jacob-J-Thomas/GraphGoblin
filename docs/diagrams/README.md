# Diagrams

Six one-page draw.io diagrams of GraphGoblin ([#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624)). Each file is a `.drawio.svg`: GitHub renders it as an image, and draw.io opens the same file for editing because the SVG embeds the diagram. The SVG is the only source; there is no separate `.drawio` file. The diagrams are drawn by hand, not generated from code.

<!-- diagram-index:start -->

| #   | Diagram                                                    | What it shows                                                                                                    |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | [System context](01-system-context.drawio.svg)             | GraphGoblin on one machine, the people and agents that use it, and every external system it talks to             |
| 2   | [Layers](02-layers.drawio.svg)                             | Packages and apps, the layer rules between them, and how the layers communicate                                  |
| 3   | [Run execution](03-run-execution.drawio.svg)               | How a run is admitted, executed node by node, persisted, observed and recovered                                  |
| 4   | [Harness integrations](04-harness-integrations.drawio.svg) | How Codex, Claude Code and Ollama are reached for inference, and how the plugins expose GraphGoblin to them      |
| 5   | [Install and launch](05-install-and-launch.drawio.svg)     | Installation and launch on Windows, macOS and Linux, and the one-instance-per-machine rule                       |
| 6   | [AIDLC delivery](06-aidlc-delivery.drawio.svg)             | How work moves from an issue through gates, implementation, cross-family review, QA and merge in this repository |

<!-- diagram-index:end -->

## Edit a diagram

1. Open the `.drawio.svg` in draw.io desktop or the draw.io VS Code extension, edit it, and save it in place. Keep the `.drawio.svg` extension so draw.io keeps embedding the diagram.
2. To export from the command line instead, write the diagram as draw.io XML and run draw.io desktop's exporter with the embedded diagram, uncompressed XML, the light theme and a 24 px border:

   ```
   draw.io -x -f svg -e -u --theme light -b 24 -o docs/diagrams/<name>.drawio.svg <source>.drawio
   ```

3. Check the result at the size GitHub shows it, then update the "As of" line in the diagram's subtitle.

## Shared conventions

All six diagrams use the same visual language, so a colour or line style means the same thing everywhere.

| Element              | Fill      | Stroke    | Meaning                                                                            |
| -------------------- | --------- | --------- | ---------------------------------------------------------------------------------- |
| Rounded box          | `#DAE8FC` | `#6C8EBF` | GraphGoblin app or composition root (`apps/*`)                                     |
| Rounded box          | `#D5E8D4` | `#82B366` | GraphGoblin core package (`contracts`, `domain`, `engine`)                         |
| Rounded box          | `#FFF2CC` | `#D6B656` | Infrastructure, adapters and clients (`infrastructure`, `adapter-*`, `api-client`) |
| Rounded box          | `#E1D5E7` | `#9673A6` | External system or tool GraphGoblin does not own                                   |
| Cylinder             | `#FFE6CC` | `#D79B00` | Durable storage                                                                    |
| Rounded box          | `#F5F5F5` | `#666666` | Person, role or decision maker                                                     |
| Rounded box          | `#F8CECC` | `#B85450` | Failure, refusal or recovery path                                                  |
| Dashed container     | none      | `#999999` | Boundary: machine, process, package group or phase                                 |
| Solid arrow          |           | `#555555` | Call, request or control flow                                                      |
| Dashed arrow         |           | `#555555` | Event, stream, notification or other asynchronous flow                             |
| Red dashed arrow     |           | `#B85450` | Failure or recovery flow                                                           |
| Numbered dark circle | `#333333` |           | Step order in a flow                                                               |

<!-- diagram-conventions:end -->

## 1. System context

<!-- diagram-01:start -->
<!-- diagram-01:end -->

## 2. Layers and how they communicate

<!-- diagram-02:start -->
<!-- diagram-02:end -->

## 3. How a run executes

<!-- diagram-03:start -->
<!-- diagram-03:end -->

## 4. Codex, Claude and Ollama integrations

<!-- diagram-04:start -->
<!-- diagram-04:end -->

## 5. Installation and launch on Windows, macOS and Linux

<!-- diagram-05:start -->
<!-- diagram-05:end -->

## 6. AIDLC delivery flow

<!-- diagram-06:start -->
<!-- diagram-06:end -->

## Keeping the diagrams accurate

<!-- diagram-accuracy:start -->

The diagrams are drawn by hand in draw.io and never generated from code, so they stay accurate only when the changes that affect them update them.

- **Review rule.** A change to how the layers communicate (a new app or package, a changed dependency direction, a new protocol, transport or process boundary) updates [the layers diagram](02-layers.drawio.svg) in the same pull request. A change that alters what another diagram shows updates that diagram; the **Update it when** line in its section says which changes those are. Reviewers hold pull requests to this rule, which [AGENTS.md](../../AGENTS.md) also states.
- **Owner approval.** The owner sees and approves every diagram before [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624) can close (owner requirement, 2026-11-28). Opposite-family review and a passing CI run are not enough on their own.
- **`pnpm check:diagrams`** runs in `pnpm check` and in the Repository checks CI job. It fails when a `.drawio.svg` does not open as a draw.io diagram (the file, its embedded diagram or a page's model is not well-formed XML, its SVG embeds no diagram in a `content` attribute, a page does not decode, or nothing is drawn on a layer), when no Markdown file outside `docs/diagrams/` renders a relative link or image to it, or when a rendered Markdown link points at a `.drawio.svg` that does not exist. Links from this index do not count, and neither does text that GitHub would not render as a link, such as an unused reference definition or an example in a code block. The check does not compare a diagram with the code, check its layout or check the conventions above; the review rule covers that.

<!-- diagram-accuracy:end -->
