const { Router } = require('express');
const auth = require('../middlewares/auth');
const { list, summary, create, update, remove } = require('../controllers/weightController');

const router = Router();

router.use(auth);

router.get('/', list);
router.get('/summary', summary);
router.post('/', create);
router.put('/:id', update);
router.delete('/:id', remove);

module.exports = router;
