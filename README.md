# Project Manager

Generic project manager agent: it runs a project from a Cinatra project template item, with any project tool. It reads the template, asks the agent of your project tool to set the project up and to comment on and close work items, and starts the agent that does each task, once, with the task text as its brief. It follows due dates, dependencies and approval gates. People mark checkpoints done and decide approvals.

## Works with

- Cinatra project template items, which hold the tasks of a project
- The agent of your project tool, for example the Plane agent. It is the only agent that changes anything in the project tool, and it shows every write to a person first
- The agents that the template names for its tasks

## Capabilities

- Read a project template item: its tasks, due days, dependencies, approval gates and the agent that does each task
- Check the template before it asks anyone for anything: a template that was read in part, or that does not meet the project template contract (ids, dependencies without a cycle, day offsets, agents with one binding per role, approvals and acceptance criteria), is refused
- Ask the agent of the project tool to set the project up once, and to read the work items of the project as the tool holds them now, without creating or changing anything
- Start the agent of each ready task once, with the task title and body as its brief, and only when that agent is installed and approved here; asking again never starts a second run
- Start a task only when its dependencies are done, its start date has come and no person has claimed its work item, and list overdue work
- Record the template item, tool agent, workspace and project manager the first time a project runs. Each run asks the tool agent for its current workspace before set-up. If any value differs or the workspace is missing or unreadable, the run stops and explains why before anything changes in the tool.
- Ask the agent of the project tool to comment on a work item and to close it when the agent of the task has finished, and read what became of each request before it counts it as done
- Work for the day of each run when no date is given, for example on a repeated schedule
- Leave checkpoints to people: a person marks a checkpoint done, and a person decides an approval
- Send the work of a rejected approval back to its agent for revision, once
- Report refusals and failed runs as they are, without trying again with other arguments
