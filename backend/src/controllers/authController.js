const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../lib/prisma');

async function register(req, res) {
  // Cadastro público fica desligado em produção: só com ALLOW_REGISTER=true no ambiente.
  if (process.env.ALLOW_REGISTER !== 'true') return res.status(404).json({ error: 'Not found' });

  const { name, email, password } = req.body;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return res.status(400).json({ error: 'E-mail já cadastrado' });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: { name, email, passwordHash },
  });

  return res.status(201).json({ id: user.id, name: user.name, email: user.email });
}

async function login(req, res) {
  const { email, password } = req.body;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return res.status(401).json({ error: 'Credenciais inválidas' });

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) return res.status(401).json({ error: 'Credenciais inválidas' });

  const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '1095d' });

  return res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
}

module.exports = { register, login };
