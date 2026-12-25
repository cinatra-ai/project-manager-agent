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
- Keep a project on the template item, the project tool and the project manager it was set up with: once the run has passed its template and input check and before it asks any tool agent, it saves a project binding record (a Cinatra project template package record type) only if none exists for the project reference, and refuses a run whose template item, tool agent or project manager differs from the stored one, in one sentence. The agent of the project tool also refuses a project that names another one
- Ask the agent of the project tool to comment on a work item and to close it when the agent of the task has finished, and read what became of each request before it counts it as done
- Move the project's date only when a person asks (`move_request`, with the new date as `anchor_date` and the old date named in the request): list every open work item with its present and its new date, ask the tool agent to move the items that still follow the old date, and list apart the ones a person changed, which stay unless the person says so. Without the old date it asks for it. Closed items never change, and a person releases or declines every change. The dates in the project tool hold until a change is released: a run that carries a move request starts no task, later runs read the tool anew and go by its dates, and the answer names every asked task that could start before the release. The same change is asked once. A task without a day offset is never asked. The tool agent must take the `reschedule` request
- Leave checkpoints to people: a person marks a checkpoint done, and a person decides an approval
- Send the work of a rejected approval back to its agent for revision, once
- Report refusals and failed runs as they are, without trying again with other arguments
