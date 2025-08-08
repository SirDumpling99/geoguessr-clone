/*
 * GeoGuessr‑style multiplayer game server
 *
 * This server implements a simple geography guessing game using WebSockets (Socket.IO)
 * and Express. The server maintains rooms, players and rounds. Each round
 * presents either a city name or a flag (depending on the selected mode).
 * Players place a marker on the map to guess the location or country. The
 * server computes scores using the Haversine formula for distance based
 * scoring in city and random modes, and binary scoring for flag mode.  A
 * generous amount of comments are included to aid understanding and allow
 * for extension of the game logic. See README.md in the project root for
 * instructions on running the server and connecting the client.
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

// Constants
const EARTH_RADIUS_KM = 6371; // mean Earth radius in kilometres

// Utility: convert degrees to radians
function toRad(deg) {
  return deg * Math.PI / 180;
}

// Calculate the great‑circle distance using the haversine formula.  This
// implementation follows the formula described by Movable Type Scripts【253701823716743†L39-L51】.  The
// function returns the distance in kilometres.
function haversineDistance(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(phi1) * Math.cos(phi2) *
            Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

// Predefined list of major cities.  Each entry includes a name and its
// approximate latitude and longitude.  These coordinates are widely
// available from open datasets; see the Movable Type Scripts site for the
// distance formula reference【253701823716743†L39-L51】.  Additional cities can be appended to this list.
const CITIES = [
  { name: 'New York City, USA', lat: 40.7128, lon: -74.0060 },
  { name: 'London, UK', lat: 51.5074, lon: -0.1278 },
  { name: 'Paris, France', lat: 48.8566, lon: 2.3522 },
  { name: 'Tokyo, Japan', lat: 35.6895, lon: 139.6917 },
  { name: 'Sydney, Australia', lat: -33.8688, lon: 151.2093 },
  { name: 'Moscow, Russia', lat: 55.7558, lon: 37.6173 },
  { name: 'Beijing, China', lat: 39.9042, lon: 116.4074 },
  { name: 'Rio de Janeiro, Brazil', lat: -22.9068, lon: -43.1729 },
  { name: 'Cape Town, South Africa', lat: -33.9249, lon: 18.4241 },
  { name: 'Singapore', lat: 1.3521, lon: 103.8198 },
];

// Predefined list of flags with country codes.  The corresponding PNG files
// live in the client/flags directory.  The `code` field corresponds to the
// two‑letter ISO 3166‑1 alpha‑2 country code used by FlagCDN and the
// `name` field is shown when revealing the correct answer.
const FLAGS = [
  { name: 'United States', code: 'us' },
  { name: 'Canada', code: 'ca' },
  { name: 'Brazil', code: 'br' },
  { name: 'Russia', code: 'ru' },
  { name: 'India', code: 'in' },
  { name: 'Australia', code: 'au' },
  { name: 'France', code: 'fr' },
  { name: 'Nigeria', code: 'ng' },
  { name: 'Japan', code: 'jp' },
  { name: 'South Africa', code: 'za' },
  { name: 'Singapore', code: 'sg' },
];

// Room state structure
class Room {
  constructor(hostSocketId, settings) {
    this.id = uuidv4().slice(0, 6); // short unique code for room
    this.host = hostSocketId;
    this.settings = settings; // { mode, rounds, timeLimit }
    this.players = {}; // key: socketId, value: { name, score }
    this.currentRound = 0;
    this.roundData = null; // { lat, lon, cityName, flag }
    this.guesses = {}; // key: socketId, value: guess data
    this.timer = null;
  }
}

// In‑memory map of roomId → Room instance
const rooms = {};

// Setup Express and Socket.IO server
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

app.use(cors());
app.use(express.json());

// Serve static files for the client.  The client directory sits one level
// above the server directory.  We resolve the path at runtime to avoid
// relative path issues.
const path = require('path');
const clientDir = path.resolve(__dirname, '..', 'client');
app.use(express.static(clientDir));

// Endpoint to check server is alive
app.get('/ping', (req, res) => {
  res.json({ message: 'pong' });
});

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('New client connected:', socket.id);

  // Helper: broadcast updated player list to room
  function broadcastPlayerList(room) {
    const players = Object.entries(room.players).map(([sid, p]) => ({ id: sid, name: p.name, score: p.score }));
    io.to(room.id).emit('playerList', players);
  }

  // Client requests to create a room
  socket.on('createRoom', ({ name, mode, rounds, timeLimit }) => {
    // Sanitize input
    name = String(name || '').trim().substring(0, 32);
    mode = String(mode || 'flag');
    rounds = parseInt(rounds) || 5;
    timeLimit = parseInt(timeLimit) || 30;
    // Create new room
    const room = new Room(socket.id, { mode, rounds, timeLimit });
    rooms[room.id] = room;
    // Add creator as first player
    room.players[socket.id] = { name, score: 0 };
    socket.join(room.id);
    socket.emit('roomCreated', { roomId: room.id });
    // Broadcast initial player list to host (only one)
    broadcastPlayerList(room);
  });

  // Client requests to join an existing room
  socket.on('joinRoom', ({ roomId, name }) => {
    const room = rooms[roomId];
    if (!room) {
      socket.emit('errorMsg', { message: 'Room not found' });
      return;
    }
    name = String(name || '').trim().substring(0, 32);
    if (!name) {
      socket.emit('errorMsg', { message: 'Name cannot be empty' });
      return;
    }
    room.players[socket.id] = { name, score: 0 };
    socket.join(room.id);
    io.to(room.id).emit('playerJoined', { id: socket.id, name });
    broadcastPlayerList(room);
  });

  // Host requests to start the game
  socket.on('startGame', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    if (socket.id !== room.host) return; // only host can start
    if (room.currentRound > 0) return; // already started
    room.currentRound = 1;
    startRound(room);
  });

  // Player submits a guess
  socket.on('submitGuess', ({ roomId, guess }) => {
    const room = rooms[roomId];
    if (!room || !room.roundData) return;
    // Record guess for this player if not already recorded
    if (room.guesses[socket.id]) return; // ignore duplicate guesses
    room.guesses[socket.id] = guess;
    // Notify others that this player has guessed
    io.to(room.id).emit('guessReceived', { playerId: socket.id });
    // If all players have guessed, end round immediately
    const allGuessed = Object.keys(room.players).every((pid) => room.guesses[pid]);
    if (allGuessed) {
      clearTimeout(room.timer);
      endRound(room);
    }
  });

  // Handle client disconnection
  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    // Remove player from any rooms they are part of
    for (const roomId of Object.keys(rooms)) {
      const room = rooms[roomId];
      if (room.players[socket.id]) {
        delete room.players[socket.id];
        io.to(room.id).emit('playerLeft', { id: socket.id });
        broadcastPlayerList(room);
        // If host leaves, pick a new host or close room
        if (room.host === socket.id) {
          const remaining = Object.keys(room.players);
          if (remaining.length > 0) {
            room.host = remaining[0];
            io.to(room.id).emit('newHost', { id: room.host });
          } else {
            delete rooms[roomId];
            return;
          }
        }
      }
    }
  });

  // Start a new round for the given room.  Picks a random city or flag
  // depending on the room settings, then notifies all players via
  // `roundStart`.  Also sets a timeout for the round based on
  // `timeLimit` and schedules a call to `endRound` when time expires.
  function startRound(room) {
    room.guesses = {};
    // Generate round data depending on mode
    const mode = room.settings.mode;
    if (mode === 'city') {
      // Pick random city from list
      const city = CITIES[Math.floor(Math.random() * CITIES.length)];
      room.roundData = { cityName: city.name, lat: city.lat, lon: city.lon };
      io.to(room.id).emit('roundStart', {
        round: room.currentRound,
        mode: 'city',
        display: city.name,
        timeLimit: room.settings.timeLimit,
      });
    } else if (mode === 'random') {
      // Generate random lat/lon on land?  For simplicity pick random coordinates anywhere
      const lat = (Math.random() * 180) - 90;
      const lon = (Math.random() * 360) - 180;
      room.roundData = { lat, lon };
      io.to(room.id).emit('roundStart', {
        round: room.currentRound,
        mode: 'random',
        display: 'Random Location',
        timeLimit: room.settings.timeLimit,
      });
    } else {
      // default to flag mode
      const flag = FLAGS[Math.floor(Math.random() * FLAGS.length)];
      room.roundData = { flag: flag.code, countryName: flag.name };
      io.to(room.id).emit('roundStart', {
        round: room.currentRound,
        mode: 'flag',
        display: flag.code,
        timeLimit: room.settings.timeLimit,
      });
    }
    // Set timer for the round
    room.timer = setTimeout(() => {
      endRound(room);
    }, room.settings.timeLimit * 1000);
  }

  // End the current round: compute scores, update player totals, send results,
  // increment round or finish game.  For city and random modes, scores are
  // based on distance using the formula points = max(0, round(5000 - 10 × distance_km))
  // as specified by the original GeoGuessr rules.  For flag mode, score is
  // either 2000 for a correct guess (clicking inside the true country) or 0.
  function endRound(room) {
    clearTimeout(room.timer);
    const mode = room.settings.mode;
    const results = [];
    // Determine correct answer details
    let correctDetails;
    if (mode === 'city') {
      correctDetails = {
        name: room.roundData.cityName,
        lat: room.roundData.lat,
        lon: room.roundData.lon,
      };
    } else if (mode === 'random') {
      correctDetails = {
        lat: room.roundData.lat,
        lon: room.roundData.lon,
      };
    } else {
      correctDetails = {
        countryName: room.roundData.countryName,
        code: room.roundData.flag,
      };
    }
    // Compute results for each player
    for (const [pid, player] of Object.entries(room.players)) {
      const guess = room.guesses[pid];
      let distanceKm = null;
      let points = 0;
      let correct = false;
      if (mode === 'flag') {
        if (guess && guess.countryCode) {
          correct = guess.countryCode.toLowerCase() === room.roundData.flag;
          points = correct ? 2000 : 0;
        }
      } else {
        if (guess && guess.lat != null && guess.lon != null) {
          distanceKm = haversineDistance(
            guess.lat,
            guess.lon,
            room.roundData.lat,
            room.roundData.lon,
          );
          const rawScore = 5000 - Math.round(distanceKm * 10);
          points = rawScore > 0 ? rawScore : 0;
        }
      }
      room.players[pid].score += points;
      results.push({ id: pid, name: player.name, distanceKm, points, correct });
    }
    // Send round end event
    io.to(room.id).emit('roundEnd', {
      correct: correctDetails,
      results,
    });
    // Determine if more rounds remain
    if (room.currentRound < room.settings.rounds) {
      room.currentRound += 1;
      // Give a short break between rounds
      setTimeout(() => startRound(room), 5000);
    } else {
      // Game over
      io.to(room.id).emit('gameOver', {
        leaderboard: Object.entries(room.players)
          .map(([id, p]) => ({ id, name: p.name, score: p.score }))
          .sort((a, b) => b.score - a.score),
      });
      // Clean up room state after a delay to allow clients to view results
      setTimeout(() => {
        delete rooms[room.id];
      }, 60000);
    }
  }
});

// Start the server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`GeoGuessr clone server is running on port ${PORT}`);
});