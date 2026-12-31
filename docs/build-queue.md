# Sharing memory between agents

Several agents that build at once can use up a computer's memory. FLESH gives them a queue. It covers all projects on one machine.

In an agent's shell, put `flesh heavy` in front of a build, a full test run or a browser session, and say how many GB it needs at most. The default is 4:

```sh
flesh heavy --gb 6 -- make test
```

Agents are told about this by themselves. Commands you type in your own terminal run directly.

- The queue looks at the free memory and at the limit for agents, where there is one.
- A build that is larger than the limit runs alone. At most two smaller ones may go ahead of a large one.
- While a command waits, keep the session open or raise its timeout. A stuck run can be stopped from its card in the chat.
- An agent with full access can look and act through `flesh_control`: `builds.list`, `agents.stop` (with `target`) and `threads.stop` (with `thread_id`).

| System | Queue | Shared memory limit |
|---|---|---|
| Linux with systemd | yes | 8 GB for all agents together. Change it under **Agent memory limit** in Settings |
| Linux without systemd, macOS | yes | no |
| Windows | no, the command runs directly | no |

On Linux and macOS the command needs Bash and `curl`. If the queue cannot be reached, it prints a warning and runs directly. If FLESH rejects the agent's key, the command does not run.

`scripts/test.sh` in this repository already asks for a turn. Wrapping it again does no harm. To test the queue itself on Linux, use a freshly built daemon:

```sh
node scripts/test-build-queue.mjs ./flesh-daemon
```
