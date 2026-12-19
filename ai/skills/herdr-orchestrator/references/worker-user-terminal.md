# Asking the user through the user terminal

hc-inbox isn't available, so ask through the user terminal, {{USER_TERMINAL}}.

{{#NOTIFY_ORCH}}
First tell the orchestrator to pause this item: `hc send {{NOTIFY_ORCH}} "{{SLUG}}: Waiting on the user"`.
{{/NOTIFY_ORCH}}
Send requests for a decision, approval or other user action directly to the user terminal:

```sh
hc send {{USER_TERMINAL}} "{{SLUG}}: Need user action: <question or action>. <Options and consequences>."
```

End your turn and wait for the reply from {{USER_TERMINAL}} rather than guessing. After a restart, use the latest
addresses the orchestrator gives you.
{{#NOTIFY_ORCH}}
When the answer arrives, report it to the orchestrator (`hc send {{NOTIFY_ORCH}} "{{SLUG}}: User decision: <answer>"`)
so it can resume tracking this item.
{{/NOTIFY_ORCH}}

If you can't reach the user terminal, tell the orchestrator (`hc send {{ORCH}}`) and stop.
