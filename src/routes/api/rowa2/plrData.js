const { playerSave } = require('./board.js');

// the raw save, plus { rank, rating } off the board when they are on it. the save has no rating
// as a number, only the fight log the game solves it from
module.exports = async (req, res) => {
  try {
    const { value, board } = await playerSave(req.params.userid);
    res.json(value && board ? { ...value, board } : value);
  } catch (err) {
    res.status(500).json({ error: 'plr data request err' });
  }
};
