# Ultron

## What It Is

A **personal organization app** for goals, weekly and daily tasks, and ideas, with an **AI chat** that hides private data before it reaches the cloud.

`Python` `JavaScript` `HTML/CSS` `NVIDIA API` `Nemotron` `Prompt Engineering` `Data Privacy` `Unit Testing` `Claude Code`

![Ultron dashboard with today's sprint and nested subtopics](images/dashboard.png)

## Why I Built It

### Filter distractions to make decisions:

We deal with a massive amount of information every day. I believe that **learning to filter it and remove distractions** is one of the most important skills today to make better decisions. A good organization system helps a lot with this.

### No app fit the way I work:

I tried **TickTick, Google Calendar and Notion**, but none of them fully fit the way I work. I already had a Claude subscription, so I asked myself: **why not build my own?**

### Learn by building:

It was also a chance to explore two skills in a real project:

- **Software development:** from the idea to a working app
- **LLM integration:** added later, as an AI chat

## How It Works

![How Ultron works: the browser talks to a local Python server, which reads and saves a JSON file and sends masked questions to the NVIDIA API](images/how-it-works.png)

## FAQ

### Why a local server and no database?

It was a choice for **V1 (MVP)**: one JSON file was enough for a single user, and it let me build and test the main features first.

Moving to a **database** is already planned for **V2**. Only the server talks to the data file, so the pages should need few changes.

### What makes Ultron different?

Ultron was planned and built around **my personal preferences for organization**. It is a personal project, not a commercial product.

**Highlights**

- **Life goals always in sight:** a page for the big objectives of my life. I learned that writing them down and seeing them helps in hard or confusing moments: they remind me what I want, and not to give up
- **Future automation** (V2 and later): Ultron will become an **all-in-one organization software**, with an AI agent that answers my questions, manages my tasks and creates reports about my performance
- **Clear view:** less clutter on the screen, so I see only what I need
- **Week and day, my way:** plan the week first, then choose the tasks of the day
- **Easy to continue:** each task can keep a "Where I stopped" note
- **Adapts to my needs:** because it is a personal project, I am free to add any feature that fits the way I work

## LLM Implementation Status

### V1 (current): chat only

The AI can read my tasks, but it cannot change them.

- Give a briefing of a day or a week
- Answer questions about tasks and goals
- Suggest the next step, using my notes

### V2 (planned): bring tools to the LLM (agent)

- **Manage tasks:** create, edit, complete and delete them, always with my confirmation
- **Review my work:** automatic daily and weekly summaries of what I finished
- **Help me improve:** show where I went wrong and suggest changes
- **Track time:** measure how long each task takes

## What I Developed & Learned

| Area | Keywords |
|---|---|
| **Software engineering** | `MVP scope` `Feature prioritization` `Version roadmap` `Execution plan` |
| **LLM integration** | `REST API` `API key in .env` `Model comparison` `Token limits` `Error handling` |
| **Prompt & context** | `System rules` `Read-only assistant` `Only the needed context` |
| **Data privacy** | `Data masking` `Private-task lock` `Subject filter` `Provider terms` |
| **Reliability** | `Unit tests` `Fake LLM for tests` `Daily backups` `Save conflict protection` |

## Features

- **Objectives:** big and main goals by life area
- **Weekly & daily sprints:** tasks, subtopics, repeats and time of day
- **"Where I stopped" notes:** easy to continue a task later
- **Brainstorm:** quick idea cards
- **History:** completed tasks are archived
- **AI chat:** briefings and answers about your tasks (read-only)

### Built-in Feedback

If I find a bug or have an idea while using the app, I save it right there, with the **Feedback** button at the top of every page.

- **Log:** problem or idea, priority and possible solution
- **Track:** open items sorted by priority, then marked as done
- **Result:** faster bug documentation, and a clear list of what to fix next

## How the Chat Works

```mermaid
flowchart LR
    A[Question] --> B[Pick day or week]
    B --> C[Remove private tasks]
    C --> D[Mask names and numbers]
    D --> E[LLM in the cloud]
    E --> F[Restore real words]
    F --> G[Answer]
```

Example: `Call Maria, 11 98765-4321` → `Call [NAME_1], [PHONE_1]`

> The mask lowers the risk, but it is not perfect. Demo mode, with invented tasks, is the default.

## Project Structure

Ultron has a **simple base on purpose**: it runs on my computer, with no frameworks and nothing to install.

| Part | V1 (current) | Planned |
|---|---|---|
| **Interface** | HTML, CSS and JavaScript in the browser | **V3:** installable app on the phone (PWA) |
| **Server** | Small local Python server | **V3:** access from other devices |
| **Data** | One JSON file, with daily backups | **V2:** database |

## Roadmap (Current Status)

### V1 (current): organization + AI chat

- [x] **MVP:** objectives, weekly and daily sprints
- [x] **AI chat:** read-only, with privacy mask

### V2 (planned): AI agent + database

- [ ] **AI actions:** create, edit, complete and delete tasks, with confirmation
- [ ] **AI reviews:** daily and weekly summaries, with suggestions to improve
- [ ] **Time tracking:** how long each task takes
- [ ] **Database:** replace the JSON file

### V3 (planned): phone + voice

- [ ] **Phone version (PWA):** install it from the browser and sync with the computer
- [ ] **Voice:** talk to the same chat

## How to Run

Needs only Python 3. No packages to install.

```bash
python server/server.py
```

For the chat, copy `.env.example` to `.env` and add your API key.

```bash
python -m unittest discover tests
```

## Screenshots

Click a name to open the image. All screenshots use sample data.

<details>
<summary><b>Weekly sprint with nested subtopics</b></summary>

![Weekly sprint with nested subtopics](images/weekly-sprint.png)

</details>

<details>
<summary><b>Daily sprint</b></summary>

![Daily sprint](images/daily-sprint.png)

</details>

<details>
<summary><b>Objectives</b></summary>

![Objectives](images/objectives.png)

</details>

<details>
<summary><b>Feedback</b></summary>

![Feedback](images/feedback.png)

</details>

<details>
<summary><b>Brainstorm</b></summary>

![Brainstorm](images/brainstorm.png)

</details>

<details>
<summary><b>AI chat</b></summary>

![AI chat](images/chat.png)

</details>

## Main Lessons

- **Plan before code:** choose the MVP features, leave the rest for later versions, then write an execution plan.
- **Test models, don't guess:** I compared four models on answers and speed before choosing one.
- **Less context, less exposure:** the chat sends only the day or week named in the question.
- **Thinking uses tokens too:** a low limit gave empty answers, so I raised it and added a second try.
