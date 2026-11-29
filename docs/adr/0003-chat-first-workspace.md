# ADR 0003 — Open the web workspace in a guide chat

- Status: Proposed
- Date: 2026-11-29

## Context

The web workspace waits for the eight-step setup before a person can send a message.
The owner directed that the first screen be a working chat. Personalization follows
at the person's pace.

## Decision

- Ship Guide as a Seed agent template. Its job is to help the person start a task,
  explain the workspace and offer help setting up their own assistants.
- Use Seed's explicit starter policy before the person makes an autonomy choice.
  Reads in an explicitly opened workspace can run. Writes and commands ask.
  External effects remain unavailable. Spend and credentials always require a
  person. The starter designation is visible, approval cards name the governing
  setting, and an explicit choice replaces the starter policy immediately.
- Allow a bounded model-list request to a declared on-device service without sending
  prompt, workspace or credential data. A person can disable automatic detection.
  Use the labelled scripted demo when no model is available and offer a local
  connection from the workspace.
- Keep cloud providers terminal-only with the existing sandbox and explicit opt-in.
  The web page hands off credential entry to the terminal and operating system.
- Keep existing ready configurations and saved work. Open unfinished configurations
  in Guide and offer to resume. Check for a saved cloud provider before evaluating setup
  completion so `EGRESS_REFUSED` protects existing cloud routes while preserving saved
  setup progress for the terminal route. Keep the eight steps accessible from Settings
  and the existing terminal command. Completion takes effect without restarting Bloom.

## Consequences

The demo must prove the interaction without requiring an installed model. Tests must
exercise both clean and migrated installs and verify which policy governs each
action. Model autodetection, a real local-model reply, and live credential prompts
require separate evidence.
