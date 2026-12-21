/**
 * Ridgerunners — platform game definition.
 *
 * Unlike the turn-based games, Ridgerunners is `realtime`: when the host
 * starts, server.js creates a Match (games/ridgerunners/match.js) that ticks at
 * 60 Hz, and every player's browser switches to the 3D client at /rr/.
 * Players may join a match already in progress.
 */
const defs = require('../public/rr/shared/defs.js');
const { Match } = require('./ridgerunners/match.js');

const Ridgerunners = {
  id: 'ridgerunners',
  name: 'Ridgerunners',
  description:
    'Jetpack capture-the-flag. Ski down slopes, jet over ridges, and run the enemy flag home. Bots fill the teams.',
  minPlayers: 1,
  maxPlayers: 32,
  realtime: true,
  joinInProgress: true,
  clientUrl: '/rr/',

  configSchema: [
    {
      key: 'map',
      label: 'Map',
      type: 'select',
      default: 'rotation',
      options: [
        { value: 'rotation', label: 'Rotation (all maps)' },
        ...defs.MAP_ROTATION.map((id) => ({ value: id, label: defs.MAPS[id].name })),
      ],
    },
    {
      key: 'teamSize',
      label: 'Players per team (bots fill)',
      type: 'number',
      default: 5,
      min: 1,
      max: 16,
    },
    {
      key: 'botSkill',
      label: 'Bot skill',
      type: 'select',
      default: 'normal',
      options: [
        { value: 'easy', label: 'Easy' },
        { value: 'normal', label: 'Normal' },
        { value: 'hard', label: 'Hard' },
        { value: 'elite', label: 'Elite' },
      ],
    },
    {
      key: 'scoreLimit',
      label: 'Captures to win',
      type: 'number',
      default: 5,
      min: 1,
      max: 20,
    },
    {
      key: 'timeLimit',
      label: 'Time limit (minutes)',
      type: 'number',
      default: 20,
      min: 1,
      max: 60,
    },
    {
      key: 'friendlyFire',
      label: 'Friendly fire',
      type: 'select',
      default: 'off',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'on', label: 'On (half damage)' },
      ],
    },
  ],

  createMatch(room) {
    const match = new Match({ config: room.config });
    for (const p of room.players) match.addHuman(p.id, p.name);
    match.start();
    return match;
  },
};

module.exports = Ridgerunners;
