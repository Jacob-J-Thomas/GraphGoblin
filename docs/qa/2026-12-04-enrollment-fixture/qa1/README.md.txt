# #806 independent lightweight QA

Read `report.md`, `binding.json`, `diagnostic-controls.json`, `layout-controls.json` and `hosted-failure-excerpts.log.txt`. The disposition covers the fixture correction and diagnostic proof boundaries; hosted Windows qualification remains open.

`lightweight-controls.mjs` is the independently authored supporting runner. It extracts the candidate diagnostic function into a controlled fake filesystem and exercises synthetic Node package resolution. It launches no native product, build, compiler, browser or listener. Reproduction requires the original QA parent layout, existing Node 22.23.4, the supplied isolated candidate checkout and the companion earlier packets/archives. Materialize the runner and portable bootstrap one directory above this packet, then pass the existing runtime directory and isolated repository path to the bootstrap. Do not run native qualification from this packet.

The source-input inventory identifies raw author logs and the supplied hosted log by logical name and SHA-256. Reader copies are sanitized. Historical author probes and this QA's independent controlled results remain distinct evidence tiers.
