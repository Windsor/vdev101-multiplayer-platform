/**
 * Ridgerunners — quick-chat menu.
 *
 * Press V, then a category key, then a phrase key. The server broadcasts the
 * phrase id; clients show the text and play a short radio chirp. `team: true`
 * phrases only go to your own team.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).quickchat = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MENU = [
    {
      key: 'A', label: 'Attack',
      items: [
        { key: 'A', id: 'a_go', text: 'Push up, push up!', team: true },
        { key: 'F', id: 'a_flag', text: 'Going for their flag.', team: true },
        { key: 'G', id: 'a_gen', text: 'Hitting their generator.', team: true },
        { key: 'T', id: 'a_turrets', text: 'Clearing their turrets.', team: true },
        { key: 'W', id: 'a_wait', text: 'Hold — wait for my signal.', team: true },
        { key: 'S', id: 'a_sensor', text: 'Taking down their sensor pylon.', team: true },
      ],
    },
    {
      key: 'D', label: 'Defend',
      items: [
        { key: 'D', id: 'd_base', text: 'Defend our base!', team: true },
        { key: 'F', id: 'd_flag', text: 'Cover our flag!', team: true },
        { key: 'G', id: 'd_gen', text: 'Protect the generator!', team: true },
        { key: 'C', id: 'd_carrier', text: 'Escort our carrier!', team: true },
        { key: 'O', id: 'd_onit', text: 'I\'m on defense.', team: true },
      ],
    },
    {
      key: 'F', label: 'Flag',
      items: [
        { key: 'T', id: 'f_taken', text: 'Our flag is taken!', team: true },
        { key: 'H', id: 'f_have', text: 'I have the flag!', team: true },
        { key: 'S', id: 'f_secure', text: 'Our flag is secure.', team: true },
        { key: 'R', id: 'f_return', text: 'Return our flag!', team: true },
        { key: 'P', id: 'f_pass', text: 'Incoming flag toss — catch!', team: true },
        { key: 'C', id: 'f_clear', text: 'Clear the stand, carrier inbound!', team: true },
      ],
    },
    {
      key: 'E', label: 'Enemy',
      items: [
        { key: 'B', id: 'e_base', text: 'Enemies in our base!', team: true },
        { key: 'H', id: 'e_heavy', text: 'Enemy heavy incoming!', team: true },
        { key: 'C', id: 'e_capper', text: 'Fast capper inbound!', team: true },
        { key: 'D', id: 'e_disabled', text: 'Their generator is down!', team: true },
        { key: 'G', id: 'e_ourgen', text: 'Our generator is down! Repair it!', team: true },
      ],
    },
    {
      key: 'S', label: 'Self',
      items: [
        { key: 'R', id: 's_repair', text: 'I need repairs!', team: true },
        { key: 'C', id: 's_cover', text: 'Cover me!', team: true },
        { key: 'O', id: 's_omw', text: 'On my way.', team: true },
        { key: 'D', id: 's_def', text: 'Defending.', team: true },
        { key: 'A', id: 's_atk', text: 'Attacking.', team: true },
        { key: 'P', id: 's_repairing', text: 'Repairing now.', team: true },
      ],
    },
    {
      key: 'R', label: 'Reply',
      items: [
        { key: 'Y', id: 'r_yes', text: 'Affirmative.', team: true },
        { key: 'N', id: 'r_no', text: 'Negative.', team: true },
        { key: 'T', id: 'r_thanks', text: 'Thanks!', team: false },
        { key: 'S', id: 'r_sorry', text: 'Sorry about that.', team: false },
        { key: 'W', id: 'r_wait', text: 'Wait one.', team: true },
        { key: 'C', id: 'r_cease', text: 'Check your fire!', team: true },
      ],
    },
    {
      key: 'G', label: 'Global',
      items: [
        { key: 'H', id: 'g_hi', text: 'Greetings, runners.', team: false },
        { key: 'G', id: 'g_gg', text: 'Good game!', team: false },
        { key: 'N', id: 'g_nice', text: 'Nice shot!', team: false },
        { key: 'W', id: 'g_woo', text: 'Woohoo!', team: false },
        { key: 'O', id: 'g_ouch', text: 'Ouch.', team: false },
        { key: 'B', id: 'g_bye', text: 'Signing off.', team: false },
        { key: 'D', id: 'g_doh', text: 'Doh!', team: false },
      ],
    },
  ];

  const BY_ID = {};
  for (const cat of MENU) for (const it of cat.items) BY_ID[it.id] = it;

  return { MENU, BY_ID };
});
