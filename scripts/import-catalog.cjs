const { readFileSync } = require('node:fs');
const { PrismaClient } = require('@prisma/client');

function readEvents(file) {
  const source = readFileSync(file, 'utf8');
  const rows = JSON.parse(source.match(/agendaEvents[^=]*=\s*(\[[\s\S]*\]);?\s*$/)?.[1]);
  return rows.map((row) => {
    const { id, title, summary: description, organizer, specialty, sourcePath } = row;
    const startAt = new Date(row.start + 'T00:00:00-05:00');
    const endAt = new Date(row.end + 'T00:00:00-05:00');
    endAt.setUTCDate(endAt.getUTCDate() + 1);
    const officialUrl = row.officialUrl ? new URL(row.officialUrl) : null;
    if (!/^[a-z0-9_-]+$/.test(id) || !title?.trim() || !sourcePath?.startsWith('/evento/') || !(startAt < endAt) ||
      (officialUrl && (officialUrl.protocol !== 'https:' || officialUrl.username || officialUrl.password))) {
      throw new Error('Referencia de agenda no válida: ' + id);
    }
    const modality = row.modality !== 'Por confirmar' ? row.modality : null;
    const city = row.city !== 'Por confirmar' ? row.city : null;
    const searchKey = [title, organizer, city, specialty, description].join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return { id, title, description, startAt, endAt, allDay: true, sourcePath, officialUrl: officialUrl?.href, organizer, specialty, city, modality, searchKey };
  });
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Uso: npm run catalog:import -- ruta/a/agenda.ts');
  const rows = readEvents(file);
  const db = new PrismaClient();
  try {
    const { count } = await db.meuredEvent.createMany({ data: rows, skipDuplicates: true });
    console.log('Agenda. Registros leídos: %d. Nuevos: %d. Sin cambios: %d.', rows.length, count, rows.length - count);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
