/**
 * Reviewed exact construction sites for the notice convention gate (#626,
 * check-notice-conventions.mjs). Each entry names one production file, the lexical owner and
 * v1 identity the construction rule reports for one site (notice-conventions-rule.mjs), one of
 * the rule's four categories, and the purpose a reviewer confirmed in the complete source. An
 * entry allows that one construction and nothing else: matching is the rule's own, never widened
 * here, and each entry must match exactly once in a file the gate scanned.
 *
 * Categories: `domain-control` is a native button that performs its own domain action, never a
 * notice close; `field-validation` is an error or rule tied to its invalid field;
 * `ongoing-progress` is the state of an operation or read still under way; and
 * `control-announcement` is required context or an announcement owned by a local control
 * (eligibility, consequences, state). Optional outcome prose belongs in the shared Notice and is
 * never an exception. A purpose explains its site; it cannot broaden identity matching.
 */
export const NOTICE_EXCEPTIONS = Object.freeze([
  {
    name: 'chat-send-reason-progress',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:e2159a306c7cf21114c494762de340f6f0f4d952fdccae57ca3c0385389cb439',
    category: 'ongoing-progress',
    purpose:
      'Send reason describing the blocked Send button; it is a status region only while a submission is sending or its unconfirmed outcome is being checked.',
  },
  {
    name: 'chat-microphone-button',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:ecd9d6afb0ab6c3d0f2635befc8c568dba407960ef73a1b295efe15a77d04848',
    category: 'domain-control',
    purpose:
      'Microphone button for the selected recording or dictation mode, including while a native request runs and the next message may wait in the queue. A description explains why capture is unavailable.',
  },
  {
    name: 'chat-send-button',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:bd3afa2ddcde5bfb7160aaf3023f0157a356192d0ed68d0150ecb2fb691bc67f',
    category: 'domain-control',
    purpose:
      'Composer submit button that sends the typed message or the voice draft once, described by the send reason while sending is blocked.',
  },
  {
    name: 'chat-dictation-progress',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:563b5d4941ef4842de3cce8f1b75e8fe444211170d826a33280f97ea612f2043',
    category: 'ongoing-progress',
    purpose:
      'Shows the active recording, finalization or transcription phase until the draft is ready or the user cancels.',
  },
  {
    name: 'chat-recording-progress',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:24815001ef8277929fd59d782d4c170adfa34c7b84317ecffd691ef4b8537165',
    category: 'ongoing-progress',
    purpose:
      'Ongoing capture progress: opening the microphone, the running recording duration and finalizing the recording, shown only while capture is busy.',
  },
  {
    name: 'chat-audio-reason-setup-button',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:75a30fbb72090c59d4eae85da4b25a1b06984a45b4d31d027259288f5a8cb966',
    category: 'domain-control',
    purpose:
      'Set up voice action inside the unavailable-voice reason under the composer; it opens owner voice setup and changes no conversation state.',
  },
  {
    name: 'chat-voice-settings-button',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:563e1a778c88a480efbc17db3cd7cca95c1c1decb9a64c00a59cadd031fbf031',
    category: 'domain-control',
    purpose:
      'Voice settings action under the composer for owners when voice is available; it opens voice setup and changes no conversation state.',
  },
  {
    name: 'chat-conversation-announcement',
    file: 'apps/web/src/chat/ChatSurface.tsx',
    owner: 'ChatSurface',
    identity: 'v1:5a909d9deb15554f47057843d1d6f60512f8b509f777ad799c2d608df304469b',
    category: 'control-announcement',
    purpose:
      'Polite conversation status announcing a newly arrived reply as conversation content, and why an activated microphone could not record; chat, voice and upload failures use Notice.',
  },
  {
    name: 'devices-pairing-progress',
    file: 'apps/web/src/chat/DevicesPage.tsx',
    owner: 'PairDialog',
    identity: 'v1:bebfa67efc85f0784e6fb264b4950ea533a8f8934ecc177aac703925fe32a681',
    category: 'ongoing-progress',
    purpose:
      'Pairing dialog progress while the setup check or the pairing link request is pending; its result or failure Notice replaces it.',
  },
  {
    name: 'devices-loading-progress',
    file: 'apps/web/src/chat/DevicesPage.tsx',
    owner: 'DevicesPage',
    identity: 'v1:9a62863d171433a8498ad1e4f2937fd6a313188b8609ee546cc4dfe6939bf7be',
    category: 'ongoing-progress',
    purpose:
      'Initial device list load in progress, shown only until the devices or the load failure Notice with its Retry now action appear.',
  },
  {
    name: 'history-end-of-list-status',
    file: 'apps/web/src/components/HistoryState.tsx',
    owner: 'HistoryState',
    identity: 'v1:c108f76bb6faf528f90516093fdf01c91e5676203e2f8ad69d8dfb5be1a4bca8',
    category: 'control-announcement',
    purpose:
      'Paging footer state that replaces Load more once appended history is exhausted; it keeps the footer height and takes focus after the last user append.',
  },
  {
    name: 'main-nav-menu-button',
    file: 'apps/web/src/components/layout/MainNav.tsx',
    owner: 'MainNav',
    identity: 'v1:37767bbda611d89f03a6cdc2723e58cada4aa3c46c5248d03ec23553e22de029',
    category: 'domain-control',
    purpose:
      'Narrow-screen Menu disclosure button for the main navigation panel, with aria-expanded, aria-controls and Escape returning focus to it.',
  },
  {
    name: 'loop-name-taken-help',
    file: 'apps/web/src/components/loop-name-conflict.tsx',
    owner: 'LoopNameTakenHelp',
    identity: 'v1:307ed0b13bfd05104c2166419af757c8a11a876ea86067d748874856649c4551',
    category: 'field-validation',
    purpose:
      'Name-in-use refusal under the name field, linked to it as its invalid description; its alert role is off where the shared notice already announced the refusal.',
  },
  {
    name: 'loop-name-retry-progress',
    file: 'apps/web/src/components/loop-name-conflict.tsx',
    owner: 'LoopNameRetryForm',
    identity: 'v1:deacbedd8d6c5880cfc2fb57ce52bdd029c0a2d67f100e69a46baeabf46edf5d',
    category: 'ongoing-progress',
    purpose:
      'Progress of the deliberate retry under another name, shown only while that import or template draft request is pending.',
  },
  {
    name: 'canvas-control-announcements',
    file: 'apps/web/src/editor/Canvas.tsx',
    owner: 'Canvas',
    identity: 'v1:0d32554318a7909685195682e9c187e00784317d08aac433e1d40e7926b58692',
    category: 'control-announcement',
    purpose:
      'Polite canvas region for route segment drags, nudges and resets, refused stale connection actions, and routes a card drop reset; Space cards results use Notice.',
  },
  {
    name: 'classifier-models-loading-status',
    file: 'apps/web/src/editor/ClassifierField.tsx',
    owner: 'ClassifierField',
    identity: 'v1:df259edaef5b0e0831dec0c50014c4edc991df79b002adef6b3601c5bffae2ba',
    category: 'ongoing-progress',
    purpose:
      'Classifier field help that describes the select; it is a status region only while the classifier catalog is loading, and otherwise plain field help.',
  },
  {
    name: 'claude-policy-unsupported-error',
    file: 'apps/web/src/editor/ClaudePolicyField.tsx',
    owner: 'ClaudePolicySelect',
    identity: 'v1:b215a1a3e6167e5c7dad7aa78874356e008fca7ab785fe40c415cd55c23d38df',
    category: 'field-validation',
    purpose:
      'Error for a saved sandbox and approval pair the listed policies do not support; it stays until the author chooses a supported policy in this field.',
  },
  {
    name: 'claude-policy-unavailable-status',
    file: 'apps/web/src/editor/ClaudePolicyField.tsx',
    owner: 'ClaudePolicySelect',
    identity: 'v1:5170c5054750953e1272a4b26066c01ca718bacacba68b2b2382f2141a5f6135',
    category: 'control-announcement',
    purpose:
      'Explains why the policy select is read-only while no supported Claude policy can be listed, and that the saved policy is unchanged.',
  },
  {
    name: 'editor-held-input-announcement',
    file: 'apps/web/src/editor/EditorPage.tsx',
    owner: 'EditorPage/heldInputAnnouncement',
    identity: 'v1:9d204db19ff1bc55e6b9a16760221d46ad24a79c5e9dd874c2587a2996ec396f',
    category: 'control-announcement',
    purpose:
      'One polite announcement, in the page or the open node dialog, that field input began to be held in this window only (#526); it is empty otherwise.',
  },
  {
    name: 'editor-reconciling-progress',
    file: 'apps/web/src/editor/EditorPage.tsx',
    owner: 'EditorPage/notices',
    identity: 'v1:caff66f99bb27e575665cf268ef9e51a0c90411c13387a86e9e9f02d9cc20568',
    category: 'ongoing-progress',
    purpose:
      'Server and device reconciliation still in progress after the editor became available, before any save is allowed.',
  },
  {
    name: 'execution-limit-field-error',
    file: 'apps/web/src/editor/ExecutionLimitField.tsx',
    owner: 'ExecutionLimitField',
    identity: 'v1:31ad5cf3867f53911e24a7e1ae7d2a66ef8e56c183c5f4ff5f3d0c30ac725171',
    category: 'field-validation',
    purpose:
      'Unparsed, incomplete or out-of-range limit error linked to the number input, which stays invalid until the value is corrected or the mode changes.',
  },
  {
    name: 'harness-switch-status',
    file: 'apps/web/src/editor/HarnessField.tsx',
    owner: 'HarnessField',
    identity: 'v1:4eb4b14acbe75806e67935910ac44f3d7a59488961c7cfc097599f31e00d9d03',
    category: 'control-announcement',
    purpose:
      'Harness switch status that the harness radios describe: waiting for the first lookups, or why model and effort were left unchanged by the switch.',
  },
  {
    name: 'issue-badge-trigger',
    file: 'apps/web/src/editor/IssueBadge.tsx',
    owner: 'IssueBadge',
    identity: 'v1:2740a5d67e889c78c1a051d44f38d679e267462ecea51c3b632cfe28e7b6c84d',
    category: 'domain-control',
    purpose:
      'Node issue badge button that opens the issue popover, named by the issue count and node id and inert to canvas drag, pan and keys.',
  },
  {
    name: 'issue-list-row-button',
    file: 'apps/web/src/editor/IssuePopover.tsx',
    owner: 'IssueList',
    identity: 'v1:12ece16c48577f44a77cc76c0e6dc70469d9b5b3f219aa487fe78ecc63f4e474',
    category: 'domain-control',
    purpose:
      'Issue row button that opens the node editor at the issue field, or focuses that field in place, without changing validation state.',
  },
  {
    name: 'loop-name-field-error',
    file: 'apps/web/src/editor/LoopSettingsPanel.tsx',
    owner: 'LoopSettingsPanel',
    identity: 'v1:f37ee7ea255973fa1c00426557a8673ab0fc52a5ec84ae6f9c3f0ee8346ff2df',
    category: 'field-validation',
    purpose:
      'Contract error for the loop name linked to the name input, which stays invalid while the name breaks the contract rule.',
  },
  {
    name: 'node-id-field-error',
    file: 'apps/web/src/editor/NodeEditorDialog.tsx',
    owner: 'NodeEditorDialog',
    identity: 'v1:0786f50034622ab0c0387c90d118b633b11bd55480581a67ee679d1836bd0b84',
    category: 'field-validation',
    purpose:
      'Node id format, duplicate or rename refusal error linked to the node id input until the typed id is corrected or applied.',
  },
  {
    name: 'node-label-field-error',
    file: 'apps/web/src/editor/NodeEditorDialog.tsx',
    owner: 'NodeEditorDialog',
    identity: 'v1:d3b713f3b1cc03e7cc9e27a51580cec560f7d7e61618ab36bda4dab6fe9fd1bb',
    category: 'field-validation',
    purpose:
      'Loop validation error for the node label linked to the label input while the label stays invalid.',
  },
  {
    name: 'decision-review-blocked-reason',
    file: 'apps/web/src/editor/NodeEditorDialog.tsx',
    owner: 'NodeEditorDialog',
    identity: 'v1:ddc509f4e1a15b1e922c831f97e97562af792b64854457d2ffc1713b0652f5ed',
    category: 'control-announcement',
    purpose:
      'Inside the decision change review, explains why this conversion cannot be confirmed; only Cancel change is offered while it shows (#628 boundary unchanged).',
  },
  {
    name: 'ollama-policy-field-error',
    file: 'apps/web/src/editor/OllamaPolicyFields.tsx',
    owner: 'OllamaPolicyField',
    identity: 'v1:51e2758c04cfefe47a85e59f963483b6cf8320c49d50a8404772be67f78c5f80',
    category: 'field-validation',
    purpose:
      'Error beside a saved value Ollama cannot use, shown while that value stays incompatible and remains editable in the same field.',
  },
  {
    name: 'palette-add-node-button',
    file: 'apps/web/src/editor/Palette.tsx',
    owner: 'PaletteButton',
    identity: 'v1:bd71b501bc6f2a55b6e76d3962c9f964035de33ed95845fe35abcc90129a4e59',
    category: 'domain-control',
    purpose:
      'Palette entry that adds its node kind below the graph when pressed and is the drag source for dropping that kind on the canvas.',
  },
  {
    name: 'trigger-preset-stale-preview-status',
    file: 'apps/web/src/editor/TriggerPresets.tsx',
    owner: 'TriggerPresets',
    identity: 'v1:a6a11dff100b2df12f9a01ebd3b36cb99b5ade96fb4eed556785571bb119965f',
    category: 'control-announcement',
    purpose:
      'Persistent status that the shown preset preview is out of date and must be previewed again; Apply is not offered for the stale preview.',
  },
  {
    name: 'trigger-preset-fragment-replacement',
    file: 'apps/web/src/editor/TriggerPresets.tsx',
    owner: 'TriggerPresets',
    identity: 'v1:2c56b0b7036d099360ff0608730153796b2eea92078ade26ef29b08a2481ed6d',
    category: 'control-announcement',
    purpose:
      'Consequence of applying the previewed preset, inside its review: the existing check, restore and exit fragment and its owner edits are replaced or removed.',
  },
  {
    name: 'trigger-preset-held-input-replacement',
    file: 'apps/web/src/editor/TriggerPresets.tsx',
    owner: 'TriggerPresets',
    identity: 'v1:304fd564a44eb677fab269150fbf8f31ca015d12aeeb263a29f372b3fa64fb6a',
    category: 'control-announcement',
    purpose:
      'Consequence of applying the previewed preset, inside its review: the listed unfinished trigger field input will be replaced.',
  },
  {
    name: 'trigger-preset-preview-issues',
    file: 'apps/web/src/editor/TriggerPresets.tsx',
    owner: 'TriggerPresets',
    identity: 'v1:6645f631857b652f81d55b930a565d5acb90f3d5101eabdfdee862eb571127c4',
    category: 'control-announcement',
    purpose:
      'Validation issues of the previewed preset graph inside its review; error rows are alerts and keep Apply GitHub preset disabled.',
  },
  {
    name: 'validation-indicator-trigger',
    file: 'apps/web/src/editor/ValidationIndicator.tsx',
    owner: 'ValidationIndicator',
    identity: 'v1:f732d77f540889d45ee3acdfe11e573fa1ecc5388813c569ff41cca961b69b4b',
    category: 'domain-control',
    purpose:
      'Loop issues popover button beside Publish, named by the issue counts, that lists every loop, edge and node issue.',
  },
  {
    name: 'validation-indicator-node-row',
    file: 'apps/web/src/editor/ValidationIndicator.tsx',
    owner: 'ValidationIndicator',
    identity: 'v1:50c67964ebf89ad4dc66893abe29acbbe4a3233f92653eb4e467486c7e2e3f0e',
    category: 'domain-control',
    purpose:
      'Loop issues popover row button that closes the popover and opens the editor of the node whose issues it counts.',
  },
  {
    name: 'events-freshness-status',
    file: 'apps/web/src/events/EventsPage.tsx',
    owner: 'EventsPage',
    identity: 'v1:bfbb7ae33878295bcd8b70f6169b9c81fb32ca56b0aee4cd1b7f39925e2b2799',
    category: 'ongoing-progress',
    purpose:
      'Ongoing freshness of the loaded events: a Refresh in progress, newer events found by the background check, or that check failing; an accepted Refresh outcome uses Notice.',
  },
  {
    name: 'code-field-required-error',
    file: 'apps/web/src/forms/CodeField.tsx',
    owner: 'CodeField',
    identity: 'v1:3a01798c27dbb1ecf19c682a22ee189e5137e87d80ac010de3d3a70985315756',
    category: 'field-validation',
    purpose:
      'Required-expression error linked to the code editor, which is marked invalid; it becomes an alert only after the author has edited the field.',
  },
  {
    name: 'json-schema-field-errors',
    file: 'apps/web/src/forms/JsonSchemaForm.tsx',
    owner: 'FieldErrors',
    identity: 'v1:63d9544906d6f9a18fa713f82448aeca5b0a2fc2bc1cf92b2b0ff99a601e187f',
    category: 'field-validation',
    purpose:
      'Property errors linked by id to their control, which is marked invalid until the property is edited again.',
  },
  {
    name: 'json-schema-omit-button',
    file: 'apps/web/src/forms/JsonSchemaForm.tsx',
    owner: 'OmitButton',
    identity: 'v1:8843ffb1ec4ec4dfcf3105f1c1e560953e43bb6cec0eccd6999a8e0f48ea3a26',
    category: 'domain-control',
    purpose:
      'Omit action that returns an edited optional field to absent, clears incomplete native number text and moves focus to that field.',
  },
  {
    name: 'json-schema-form-errors',
    file: 'apps/web/src/forms/JsonSchemaForm.tsx',
    owner: 'JsonSchemaForm',
    identity: 'v1:d85ebcba0d6b7300bad0099c160d8fabdca06d4870a4da735be44dca5ef99c35',
    category: 'field-validation',
    purpose:
      'Problems with the submitted value as a whole, which have no property to sit beside and keep the form from submitting until it is edited.',
  },
  {
    name: 'schema-form-root-issues',
    file: 'apps/web/src/forms/SchemaForm.tsx',
    owner: 'SchemaFormBindings/SchemaFormBindings',
    identity: 'v1:fd9cee555695ca9ab0b4462a4ce6d6c44c12216ec1d3ea7da4bef488e8f4d393',
    category: 'field-validation',
    purpose:
      'Schema issues of the whole config object, which have no field to sit beside and remain while the config stays invalid.',
  },
  {
    name: 'cron-preview-announcement',
    file: 'apps/web/src/forms/cron/control.tsx',
    owner: 'CronControl',
    identity: 'v1:0e458bdf5249426ecda21177c7b7a46a9ceb1e5fbd13859c8fb66eb923b2b733',
    category: 'control-announcement',
    purpose:
      'Debounced announcement of the schedule summary and upcoming-run preview state for the schedule control, never each keystroke.',
  },
  {
    name: 'cron-schedule-error',
    file: 'apps/web/src/forms/cron/control.tsx',
    owner: 'CronControl',
    identity: 'v1:c8a48f23fce2bd18aadb59f5cc9d63408de6d39a29aa1750a39e14295564ab08',
    category: 'field-validation',
    purpose:
      'Incomplete schedule error linked to the step, time and day inputs, an alert only while the schedule is incomplete.',
  },
  {
    name: 'cron-timezone-error',
    file: 'apps/web/src/forms/cron/control.tsx',
    owner: 'CronTimezoneControl',
    identity: 'v1:ce26c5340cb0669854892a55514d4a0a9b479dbd2b28bd2b007588df6a91be27',
    category: 'field-validation',
    purpose:
      'Time zone error linked to the time zone input, which is marked invalid until a zone the browser accepts is entered.',
  },
  {
    name: 'collection-row-announcement',
    file: 'apps/web/src/forms/fields/collection.tsx',
    owner: 'useCollectionFocus',
    identity: 'v1:5c367319831a461b1f1253e7e833943e4ed06b8d1713a0d4a77f5962d67d0521',
    category: 'control-announcement',
    purpose:
      'Polite announcement of a collection row added, removed, renamed or refused by its own Add, Remove or key control, with focus moved to match.',
  },
  {
    name: 'json-text-parse-error',
    file: 'apps/web/src/forms/fields/json.tsx',
    owner: 'JsonText',
    identity: 'v1:8f7fec6efd607f8610df2b49389fee5bb360876a353e6a765592cf0882caaefb',
    category: 'field-validation',
    purpose:
      'Polite JSON parse or schema error linked to the JSON editor, with its Discard the unparsed text action while the text is held.',
  },
  {
    name: 'json-section-held-input-refusal',
    file: 'apps/web/src/forms/fields/json.tsx',
    owner: 'JsonSection',
    identity: 'v1:535a750a33eaa8682502f8106cf382500c36fd4bfacc8bb5d7d1e4332ade1e65',
    category: 'control-announcement',
    purpose:
      'Refusal of Edit as JSON while descendant fields hold input, naming those fields with a Focus first held field recovery action.',
  },
  {
    name: 'catalog-field-status',
    file: 'apps/web/src/forms/fields/model.tsx',
    owner: 'CatalogField',
    identity: 'v1:009038cc9b511ae27fc16ac3bc7918d84e1c8d25087ed2a1244d9f334e267b96',
    category: 'control-announcement',
    purpose:
      'Model or effort picker status linked to the select: catalog loading or unavailable, read-only reasons and warnings about the kept saved choice.',
  },
  {
    name: 'shared-field-error',
    file: 'apps/web/src/forms/fields/shared.tsx',
    owner: 'FieldError',
    identity: 'v1:c6239f7e029daa62dc94c892a12d1a700a17561e887b11e4a9b384bc434463ea',
    category: 'field-validation',
    purpose:
      'Shared schema-form field error linked by id to its control, which is marked invalid while the error stands.',
  },
  {
    name: 'number-field-draft-error',
    file: 'apps/web/src/forms/fields/text.tsx',
    owner: 'NumberField',
    identity: 'v1:5dd4cf88dc4e794ef5964a553c7a2168934d71977f9c942eebe5f6b65ce32892',
    category: 'field-validation',
    purpose:
      'Incomplete or out-of-range number error linked to the number input while its unfinished draft is held.',
  },
  {
    name: 'loop-export-progress',
    file: 'apps/web/src/loops/LoopsPage.tsx',
    owner: 'LoopActions',
    identity: 'v1:59a49ca968febe54750dd0c40cdaf5491be244bb7cfd2ce7f4b6ea0b2a50b16b',
    category: 'ongoing-progress',
    purpose:
      'Export of this loop in progress, announced from the row actions until the request settles; an export failure uses Notice.',
  },
  {
    name: 'template-catalogue-retry-progress',
    file: 'apps/web/src/loops/LoopsPage.tsx',
    owner: 'TemplateCatalogue',
    identity: 'v1:a74b61908237737b958442ee40127ac52e0e2a858221743968237cfff8ae6657',
    category: 'ongoing-progress',
    purpose:
      'Re-read of the failed template catalogue in progress, or waiting for the network, said beside its Retry until the read settles; the failure itself uses Notice through ErrorState.',
  },
  {
    name: 'template-draft-progress',
    file: 'apps/web/src/loops/TemplateGallery.tsx',
    owner: 'TemplateGallery',
    identity: 'v1:aed0237b1ee508a59aea89b23b0211b3c6c50af848fde4ff6c90cc75a068698a',
    category: 'ongoing-progress',
    purpose:
      'Creating or opening the draft for this template card in progress, shown only while pending; failures use Notice.',
  },
  {
    name: 'history-selection-count',
    file: 'apps/web/src/runs/HistoryEligibility.tsx',
    owner: 'HistoryEligibilityControls',
    identity: 'v1:eaec6263c6d82d01279fea28e063fa467533216200b045baa05b1ace4b77d361',
    category: 'control-announcement',
    purpose:
      'Polite count of selected runs beside the history actions, which takes focus after a review closes; confirmation outcomes use Notice.',
  },
  {
    name: 'history-review-checking-progress',
    file: 'apps/web/src/runs/HistoryEligibility.tsx',
    owner: 'HistoryEligibilityControls',
    identity: 'v1:2d4beaf578ee3a5b16ea580d9640514036c2b2dcaac24301f02e6488723621c2',
    category: 'ongoing-progress',
    purpose:
      'Deletion preview of the selected runs being read inside the review dialog, before the review can be confirmed.',
  },
  {
    name: 'run-unconfirmed-reread-status',
    file: 'apps/web/src/runs/RunInspectorPage.tsx',
    owner: 'RunInspectorPage',
    identity: 'v1:58ea27dc2b43a896d1272507c161c201c6262389675f54dbdeda09ffaf975468',
    category: 'ongoing-progress',
    purpose:
      'Run section withheld while a read started after the connection loss is still pending; the run is shown again once that read qualifies.',
  },
  {
    name: 'run-thread-reading-progress',
    file: 'apps/web/src/runs/RunInspectorPage.tsx',
    owner: 'RunInspectorPage',
    identity: 'v1:087b5ee9fc0961e1ccc575d1979ce9dda6501038bbcfb8b8da99f084a5ad5ee3',
    category: 'ongoing-progress',
    purpose:
      'Reading the historical thread at the selected event, shown while that read is pending and the previous thread keeps its own label.',
  },
  {
    name: 'delivery-finalization-status',
    file: 'apps/web/src/runs/inspector/DeliveryPanel.tsx',
    owner: 'DeliveryPanel',
    identity: 'v1:071bbc2487e62fd1ac7a03f244e89d17cab16189614c20df7119cc12995fa176',
    category: 'ongoing-progress',
    purpose:
      'Recorded finalization progress of an ended run: pending until finalization and every delivery are recorded, then fully finalized.',
  },
  {
    name: 'replay-node-reason',
    file: 'apps/web/src/runs/inspector/RunControls.tsx',
    owner: 'RunControls',
    identity: 'v1:05f79c0cf3cc0f4dfc7bffce67993032bd091fe63cdfa3d7d61cc1f83a6426be',
    category: 'control-announcement',
    purpose:
      'Describes the replay node select: whether Replay is available at the chosen node, or why not, as the selection changes.',
  },
  {
    name: 'timeline-follow-announcement',
    file: 'apps/web/src/runs/inspector/Timeline.tsx',
    owner: 'Timeline',
    identity: 'v1:13635e0461036db413dc1b77d2c529a53049c7c25eae288699def1b0b0ba0d32',
    category: 'control-announcement',
    purpose:
      'Announces when the reader pauses following live or returns to it, with the window shown, never each live append.',
  },
  {
    name: 'timeline-event-row',
    file: 'apps/web/src/runs/inspector/Timeline.tsx',
    owner: 'Timeline',
    identity: 'v1:508d1aee0b72b608fceb1187f53372c8794756399f7394c6c383518faf3201a3',
    category: 'domain-control',
    purpose:
      'Timeline row button that selects an event, with one Tab stop for the list and arrow, page and Home or End movement between rows.',
  },
  {
    name: 'voice-gateway-checking-progress',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'VoiceSetupFlow',
    identity: 'v1:fcf04191eb582cfde4632367e6432a7264b94df4a6cae0ff85c2b51e62271417',
    category: 'ongoing-progress',
    purpose:
      'Initial voice setup read of this gateway in progress, before its steps or its load failure Notice and Check setup again action are shown.',
  },
  {
    name: 'voice-operation-progress',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'SetupSteps',
    identity: 'v1:e7037c1bc234b3ce2aafff01f708c4374da1aec7133e4cbc74fbc69f0fd1fa15',
    category: 'ongoing-progress',
    purpose:
      'Pending sample test or local install operation with download progress and read-only recovery checks; its outcome uses Notice.',
  },
  {
    name: 'voice-setup-step-announcement',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'SetupSteps',
    identity: 'v1:5ca615a4462ed09b314fa040ac18b0ede413229646a552e4bb35ac93527b2891',
    category: 'control-announcement',
    purpose:
      'Polite current step of the voice setup flow, announced as Continue and route choices move between the three steps.',
  },
  {
    name: 'voice-install-progress',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'SetupSteps',
    identity: 'v1:35ae37b8db37c62958c0526a98ac73c1d9be95d46c89733b6c72453abc679ce5',
    category: 'ongoing-progress',
    purpose:
      'Local voice installation in progress with the downloaded size, when no tracked operation on this page owns it.',
  },
  {
    name: 'voice-openai-setup-button',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'SetupSteps',
    identity: 'v1:b9a90f670ffd97c6abdd5f2354711b52014d67b7678b11292c9afa75378678c2',
    category: 'domain-control',
    purpose:
      'Set up OpenAI first action that switches the setup route to the cloud provider so that cloud fallback can be allowed afterwards.',
  },
  {
    name: 'voice-loops-checking-progress',
    file: 'apps/web/src/settings/VoiceSetupSheet.tsx',
    owner: 'LoopReview',
    identity: 'v1:bf66ee9dcfc936c56234055d094abf55ab1699ead7111675dec35cb999e1bddb',
    category: 'ongoing-progress',
    purpose:
      'Voice loop classification read in progress, before the loops or the load failure Notice are shown.',
  },
  {
    name: 'classifier-model-field-error',
    file: 'apps/web/src/settings/sections/ClassifierModelForm.tsx',
    owner: 'ClassifierModelForm/error',
    identity: 'v1:a191b55a4559d1ff3436eb7caf5567b0e55493dc2cf108775481af511366938f',
    category: 'field-validation',
    purpose:
      'Classifier form field error linked to its control after the first Save, with the first invalid field taking focus.',
  },
  {
    name: 'classifier-catalog-not-ready',
    file: 'apps/web/src/settings/sections/ClassifierModelForm.tsx',
    owner: 'ClassifierModelForm',
    identity: 'v1:1cfac7a5d34b083e48691aca5532da5afa956e46fd5d0426a6266a20818fa7ce',
    category: 'control-announcement',
    purpose:
      'Explains why Save sent nothing: a new classifier id cannot be checked before the classifier list has loaded.',
  },
  {
    name: 'default-effort-refusal',
    file: 'apps/web/src/settings/sections/DefaultsSection.tsx',
    owner: 'DefaultsSection',
    identity: 'v1:b99620764bcc6fa08bb42922c91b7992d2209db2cf49e5ac8b57c69fad1f3bd7',
    category: 'field-validation',
    purpose:
      'Server refusal of an unsupported default effort, linked to that harness effort select as its description.',
  },
  {
    name: 'ollama-address-error',
    file: 'apps/web/src/settings/sections/OllamaModelsSection.tsx',
    owner: 'ConnectionForm',
    identity: 'v1:de72ab370e56b0d4336a32f51e3c96b34ee7d59a0d1a156ccbe9fa5e2bbc55ee',
    category: 'field-validation',
    purpose:
      'Server address error linked to the address input, which is focused and marked invalid until edited.',
  },
  {
    name: 'preflight-recheck-status',
    file: 'apps/web/src/settings/sections/PreflightSection.tsx',
    owner: 'PreflightSection',
    identity: 'v1:c48630648bb120f6bc39294d8ca5b3826c5af4034f0693ead2cf7bc127701336',
    category: 'ongoing-progress',
    purpose:
      'Preflight recheck in progress, or paused offline, while the last check result stays shown beside Retry preflight.',
  },
  {
    name: 'secret-name-rule',
    file: 'apps/web/src/settings/sections/SecretsSection.tsx',
    owner: 'SecretsSection',
    identity: 'v1:c6390c58b0bdb85899d5dfb1a5114fd379ff9dd5421d21fa7f5c2c6fd6cd6ad6',
    category: 'field-validation',
    purpose:
      'Secret name rule linked to the name input; it becomes an alert while the typed name breaks the rule.',
  },
  {
    name: 'enable-switch-status',
    file: 'apps/web/src/settings/shared.tsx',
    owner: 'EnableSwitch',
    identity: 'v1:d853d1bc1c7256c39fc83818b222ddf7d01432ee6655dcb780e88f61a7e4853b',
    category: 'control-announcement',
    purpose:
      'Pending, enabled or disabled state of the switch it describes; a refused toggle uses Notice and linked help.',
  },
]);
