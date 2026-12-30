require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { EventsService } = require('../dist/events/events.service');

test(
  'Agenda publicada y confirmaciones por cuenta',
  { skip: process.env.MEURED_TEST_DATABASE !== 'isolated' },
  async (t) => {
    const db = new PrismaClient();
    t.after(() => db.$disconnect());
    const service = new EventsService(db, { publish: async () => {} });
    const context = { authUserId: 'owner' };
    const other = { authUserId: 'guest' };
    const create = (status, offset) =>
      db.meuredEvent.create({
        data: {
          createdByAuthUserId: context.authUserId,
          title: 'Evento',
          description: 'Prueba',
          status,
          startAt: new Date(Date.now() + offset),
          endAt: new Date(Date.now() + offset + 60000),
        },
      });
    const event = await create('PUBLISHED', 360000);
    const hidden = await create('DRAFT', 360000);
    const expired = await create('PUBLISHED', -360000);
    const join = (row) => service.setMyRsvp(other, row.id, { status: 'GOING' });
    const list = (user) => service.listEvents(user, { take: 50, upcoming: true });
    await assert.rejects(join(hidden), { status: 404 });
    await assert.rejects(join(expired), { status: 400 });
    await join(event);
    assert.equal((await list(other)).length, 1);
    assert.deepEqual((await list(other))[0].rsvps, [{ status: 'GOING' }]);
    assert.deepEqual((await list(context))[0].rsvps, []);
    assert.equal((await service.catalog(other, { scope: 'mine' })).total, 1);
    assert.equal((await service.catalog(context, { scope: 'mine' })).total, 0);
    assert.equal((await service.catalog(context, { scope: 'past' })).total, 1);
    await service.setMyRsvp(other, event.id, { status: 'INTERESTED' });
    assert.deepEqual((await service.getEvent(other, event.id)).rsvps, [{ status: 'INTERESTED' }]);
    assert.deepEqual((await service.getEvent(context, event.id)).rsvps, []);
    await assert.rejects(service.createEvent(context, { organizerEntityId: 'unrelated' }), { status: 403 });
    await service.setMyRsvp(other, event.id, { status: 'NONE' });
    assert.deepEqual((await list(other))[0].rsvps, []);
  },
);
