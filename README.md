# Havuz

**English** · [Türkçe](README.tr.md)

A website that helps a group of friends decide which game to play.

**Live site:** https://havuz-plwv.onrender.com (the site is in Turkish; the first load can be slow on the free plan)

## The problem

My friends at 42 Istanbul could never agree on what to play. Everyone suggested something at the same time, and no decision was made.

## How it works

1. Pick a nickname and create a room.
2. Share the room link with your friends.
3. Everyone adds games to the shared pool and votes for the ones they like.
4. The room owner starts the pick: a random draw, or the game with the most votes.

A pick needs at least 2 people in the room and games from at least 2 different people.

## Features

- Separate rooms with invite links
- Live list of who is in the room
- Mobile-friendly layout
- Private statistics page, protected by a key, that shows active users and rooms

## Tech

- Node.js server with no external packages
- Plain HTML, CSS and JavaScript
- Hosted on Render

Built with the help of AI tools.

## Run locally

Requires Node.js 20 or newer.

```bash
node server.js
```

Then open http://localhost:3000.

## Known limits

Data is kept in a single file. On the free hosting plan, rooms can be deleted when the server restarts.
