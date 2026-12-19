# Worker requests that come to you

Workers ask the user through hc-inbox when it is installed. A worker without it sends its request for user action to
you, e.g. `<hc from="t12 fix-login">fix-login: Need user action: ...</hc>`.

- Keep the sender ID and slug with the question, and bring it to the user at once, naming the item, options and
  consequences.
- Once the user decides or confirms the action, reply directly to that ID:
  `hc send t12 "fix-login: User decision: <answer>"`. The worker updates the orchestrator, so don't send the answer
  twice.
- If the worker can't receive the reply, tell the orchestrator which item and decision need attention.
- Never force a message through a permission prompt or press keys for the user.
- Pass on what the user said, not how you would do it: the approach is the worker's and scope or design is the
  user's, so bring their question to the user rather than answering it yourself.
