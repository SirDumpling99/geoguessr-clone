/*
 * Client-side logic for the GeoGuessr clone game.
 *
 * The client communicates with the backend over WebSockets using Socket.IO.
 * It provides a simple user interface to create or join a lobby, start the
 * game, display flag/city prompts, and allow players to place their guesses
 * on a Leaflet map.  After each round the server sends results which are
 * rendered in the scoreboard.  This file contains all event listeners and
 * logic required to run the game in the browser.
 */

// Establish a connection to the server.  The connection will default to the
// host that served this page.  If you deploy the backend separately you
// should change the URL accordingly (e.g. const socket = io('https://yourdomain.com')).
const socket = io();

// UI references
const welcomeScreen = document.getElementById('welcome-screen');
const createRoomBtn = document.getElementById('createRoomBtn');
const joinRoomBtn = document.getElementById('joinRoomBtn');
const createOptions = document.getElementById('create-options');
const joinOptions = document.getElementById('join-options');
const confirmCreateBtn = document.getElementById('confirmCreateBtn');
const confirmJoinBtn = document.getElementById('confirmJoinBtn');
const modeSelect = document.getElementById('modeSelect');
const roundsInput = document.getElementById('roundsInput');
const timeLimitInput = document.getElementById('timeLimitInput');
const roomIdInput = document.getElementById('roomIdInput');
const playerNameInput = document.getElementById('playerName');
const errorMessage = document.getElementById('error-message');

const lobbyScreen = document.getElementById('lobby-screen');
const lobbyRoomIdSpan = document.getElementById('lobbyRoomId');
const playerListDiv = document.getElementById('playerList');
const lobbyControlsDiv = document.getElementById('lobby-controls');

const gameScreen = document.getElementById('game-screen');
const roundInfoSpan = document.getElementById('round-info');
const timerInfoSpan = document.getElementById('timer-info');
const flagImage = document.getElementById('flag-image');
const cityNameDiv = document.getElementById('city-name');
const mapDiv = document.getElementById('map');
const scoreboardList = document.getElementById('scoreList');
const submitGuessBtn = document.getElementById('submitGuessBtn');

// Game state variables
let playerName = '';
let roomId = '';
let isHost = false;
let currentMode = '';
let guess = null;
let map = null;
let marker = null;
let countriesLayer = null;
let countdownInterval = null;
let timeRemaining = 0;

// Load GeoJSON of country boundaries.  We fetch the file once and reuse
// the layer on subsequent rounds.  The file is served locally from the
// geojson directory.
let countriesGeoJson = null;
fetch('geojson/countries.geojson')
  .then((resp) => resp.json())
  .then((data) => {
    countriesGeoJson = data;
  })
  .catch((err) => console.error('Failed to load countries GeoJSON', err));

// Utility to clear the map state between rounds
function resetMapForGuess() {
  if (!map) return;
  if (marker) {
    map.removeLayer(marker);
    marker = null;
  }
  if (countriesLayer) {
    map.removeLayer(countriesLayer);
    countriesLayer = null;
  }
  guess = null;
  submitGuessBtn.disabled = true;
}

// Utility to populate the player list in the lobby
function renderPlayerList(players) {
  playerListDiv.innerHTML = '';
  players.forEach((p) => {
    const div = document.createElement('div');
    div.textContent = `${p.name}${p.id === socket.id ? ' (you)' : ''} – ${p.score} pts`;
    playerListDiv.appendChild(div);
  });
}

// Show error message
function showError(msg) {
  errorMessage.textContent = msg;
  setTimeout(() => {
    errorMessage.textContent = '';
  }, 5000);
}

// Toggle create/join options display
createRoomBtn.addEventListener('click', () => {
  createOptions.style.display = 'block';
  joinOptions.style.display = 'none';
});
joinRoomBtn.addEventListener('click', () => {
  createOptions.style.display = 'none';
  joinOptions.style.display = 'block';
});

// Handle creating a room
confirmCreateBtn.addEventListener('click', () => {
  playerName = playerNameInput.value.trim();
  if (!playerName) {
    showError('Please enter your name');
    return;
  }
  const mode = modeSelect.value;
  const rounds = parseInt(roundsInput.value) || 5;
  const timeLimit = parseInt(timeLimitInput.value) || 30;
  socket.emit('createRoom', { name: playerName, mode, rounds, timeLimit });
  isHost = true;
});

// Handle joining a room
confirmJoinBtn.addEventListener('click', () => {
  playerName = playerNameInput.value.trim();
  if (!playerName) {
    showError('Please enter your name');
    return;
  }
  const id = roomIdInput.value.trim();
  if (!id) {
    showError('Please enter a room code');
    return;
  }
  socket.emit('joinRoom', { roomId: id, name: playerName });
});

// Listen for server events
socket.on('roomCreated', ({ roomId: id }) => {
  roomId = id;
  // Switch to lobby screen
  welcomeScreen.style.display = 'none';
  lobbyScreen.style.display = 'block';
  lobbyRoomIdSpan.textContent = roomId;
  lobbyControlsDiv.innerHTML = '';
  if (isHost) {
    const startBtn = document.createElement('button');
    startBtn.textContent = 'Start Game';
    startBtn.addEventListener('click', () => {
      socket.emit('startGame', { roomId });
    });
    lobbyControlsDiv.appendChild(startBtn);
  }
});

socket.on('errorMsg', ({ message }) => {
  showError(message);
});

socket.on('playerJoined', ({ id, name }) => {
  // New player joined; host might need to update controls but the
  // server will send an updated player list anyway.  We could also
  // display a notification here if desired.
});

socket.on('playerLeft', ({ id }) => {
  // Player left; server will send updated list
});

socket.on('newHost', ({ id }) => {
  if (socket.id === id) {
    isHost = true;
    // Show start button if not already
    if (!lobbyControlsDiv.querySelector('button')) {
      const startBtn = document.createElement('button');
      startBtn.textContent = 'Start Game';
      startBtn.addEventListener('click', () => {
        socket.emit('startGame', { roomId });
      });
      lobbyControlsDiv.appendChild(startBtn);
    }
  }
});

socket.on('playerList', (players) => {
  renderPlayerList(players);
});

// Round start event: server sends round number, mode, display (city name or flag code), and time limit.
socket.on('roundStart', ({ round, mode, display, timeLimit }) => {
  currentMode = mode;
  // Move from lobby to game screen on first round
  lobbyScreen.style.display = 'none';
  gameScreen.style.display = 'flex';
  // Reset map and UI elements
  resetMapForGuess();
  // Update round info and timer
  roundInfoSpan.textContent = `Round ${round}`;
  timeRemaining = timeLimit;
  timerInfoSpan.textContent = `${timeRemaining}s`;
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(() => {
    timeRemaining--;
    if (timeRemaining <= 0) {
      clearInterval(countdownInterval);
      timeRemaining = 0;
    }
    timerInfoSpan.textContent = `${timeRemaining}s`;
  }, 1000);
  // Update prompt depending on mode
  if (mode === 'flag') {
    // Show flag image
    flagImage.style.display = 'block';
    cityNameDiv.style.display = 'none';
    flagImage.src = `flags/${display}.png`;
    // Prepare map for country selection
    prepareMapForCountrySelection();
  } else if (mode === 'city') {
    // Show city name
    flagImage.style.display = 'none';
    cityNameDiv.style.display = 'block';
    cityNameDiv.textContent = display;
    prepareMapForPointSelection();
  } else {
    // Random mode: just tell user it's a random location
    flagImage.style.display = 'none';
    cityNameDiv.style.display = 'block';
    cityNameDiv.textContent = 'Random Location';
    prepareMapForPointSelection();
  }
});

// Round end event: server sends correct answer and results for each player
socket.on('roundEnd', ({ correct, results }) => {
  clearInterval(countdownInterval);
  // Show correct answer on map
  if (currentMode === 'city' || currentMode === 'random') {
    const { lat, lon, name } = correct;
    if (map) {
      // Add marker for correct location
      const correctMarker = L.marker([lat, lon], { title: 'Correct Location' }).addTo(map);
      // Draw line from player guess to correct location if we have guess
      if (marker) {
        const polyline = L.polyline([
          [lat, lon],
          marker.getLatLng(),
        ], { color: 'blue' }).addTo(map);
      }
      // Fit map bounds to show both markers
      const group = L.featureGroup([correctMarker, marker].filter(Boolean));
      map.fitBounds(group.getBounds().pad(0.5));
    }
    // Update left panel with correct name (if provided)
    if (name) {
      cityNameDiv.textContent = `${name}`;
    }
  } else {
    // Flag mode: highlight correct country
    // This is handled when user clicks, but we can also centre the map on the country
    // Find feature for correct country and zoom
    if (countriesLayer) {
      countriesLayer.eachLayer((layer) => {
        if (layer.feature.properties.ISO_A2.toLowerCase() === correct.code) {
          map.fitBounds(layer.getBounds().pad(0.5));
          layer.setStyle({ fillColor: '#00FF00' });
        }
      });
    }
    flagImage.src = `flags/${correct.code}.png`;
  }
  // Update scoreboard
  updateScoreboard(results);
});

// Game over event
socket.on('gameOver', ({ leaderboard }) => {
  // Show final leaderboard in scoreboard area
  scoreboardList.innerHTML = '';
  const title = document.createElement('li');
  title.textContent = 'Game Over – Final Scores';
  title.style.fontWeight = 'bold';
  scoreboardList.appendChild(title);
  leaderboard.forEach((p) => {
    const li = document.createElement('li');
    li.textContent = `${p.name}: ${p.score} pts`;
    scoreboardList.appendChild(li);
  });
  // Reset to lobby after some seconds
  setTimeout(() => {
    gameScreen.style.display = 'none';
    welcomeScreen.style.display = 'block';
    location.reload();
  }, 15000);
});

// Scoreboard update helper
function updateScoreboard(results) {
  // Each result has { id, name, distanceKm, points, correct }
  scoreboardList.innerHTML = '';
  results.forEach((res) => {
    const li = document.createElement('li');
    let text = `${res.name}: +${res.points} pts`;
    if (currentMode !== 'flag' && res.distanceKm != null) {
      text += ` (${res.distanceKm.toFixed(0)} km away)`;
    } else if (currentMode === 'flag') {
      text += res.correct ? ' (correct)' : ' (wrong)';
    }
    li.textContent = text;
    scoreboardList.appendChild(li);
  });
}

// Prepare Leaflet map for selecting a point (city/random modes)
function prepareMapForPointSelection() {
  // Initialize map if not already
  if (!map) {
    map = L.map(mapDiv).setView([20, 0], 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
  } else {
    map.setView([20, 0], 2);
  }
  // Remove countries layer and previous marker
  resetMapForGuess();
  // Add click handler to map
  map.once('click', (e) => {
    const { lat, lng } = e.latlng;
    // Remove existing marker if any
    if (marker) map.removeLayer(marker);
    marker = L.marker([lat, lng]).addTo(map);
    guess = { lat, lon: lng };
    submitGuessBtn.disabled = false;
  });
  // Enable submit button once marker placed; disabled by default
  submitGuessBtn.disabled = true;
  submitGuessBtn.onclick = () => {
    if (!guess) return;
    socket.emit('submitGuess', { roomId, guess });
    submitGuessBtn.disabled = true;
  };
}

// Prepare Leaflet map for selecting a country (flag mode)
function prepareMapForCountrySelection() {
  // Initialize map if not already
  if (!map) {
    map = L.map(mapDiv).setView([20, 0], 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
  } else {
    map.setView([20, 0], 2);
  }
  // Remove existing layers/markers
  resetMapForGuess();
  // Create geojson layer if not already loaded
  if (countriesGeoJson) {
    countriesLayer = L.geoJSON(countriesGeoJson, {
      style: {
        fillColor: '#ccc',
        fillOpacity: 0.4,
        color: '#666',
        weight: 1,
      },
      onEachFeature: (feature, layer) => {
        layer.on('click', () => {
          // Reset styles of all countries
          countriesLayer.resetStyle();
          // Highlight clicked country
          layer.setStyle({ fillColor: '#ffcc00' });
          // Store guess as ISO_A2 code in lowercase
          guess = { countryCode: feature.properties.ISO_A2.toLowerCase() };
          submitGuessBtn.disabled = false;
        });
      },
    }).addTo(map);
  }
  submitGuessBtn.disabled = true;
  submitGuessBtn.onclick = () => {
    if (!guess) return;
    socket.emit('submitGuess', { roomId, guess });
    submitGuessBtn.disabled = true;
  };
}