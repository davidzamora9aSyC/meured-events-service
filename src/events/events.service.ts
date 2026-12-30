import { Prisma } from '@prisma/client';
import { CatalogDto, normalizeSearch } from './dto/catalog.dto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MeuredContext } from './events.types';
import { CreateEventDto } from './dto/create-event.dto';
import { SetRsvpDto } from './dto/set-rsvp.dto';
import { RabbitPublisher } from '../rabbitmq/rabbitmq.publisher';

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publisher: RabbitPublisher,
  ) {}

  private viewer(authUserId: string) {
    return {
      rsvps: { where: { authUserId }, select: { status: true } },
    };
  }

  async catalog({ authUserId }: MeuredContext, filters: CatalogDto) {
    const pageSize = 12;
    const where: Prisma.MeuredEventWhereInput = {
      status: 'PUBLISHED',
      endAt: filters.scope === 'past' ? { lte: new Date() } : { gt: new Date() },
      ...(filters.scope === 'mine' && { rsvps: { some: { authUserId } } }),
      city: filters.city || undefined,
      specialty: filters.specialty || undefined,
      ...(filters.q?.trim() && {
        AND: normalizeSearch(filters.q).split(/\s+/).slice(0, 12).map((term) => ({
          searchKey: { contains: term.replace(/[\\%_]/g, '\\$&') },
        })),
      }),
    };
    const table = this.prisma.meuredEvent;
    const [items, total, cities, specialties] = await this.prisma.$transaction([
      table.findMany({
        where,
        orderBy: [{ startAt: filters.scope === 'past' ? 'desc' : 'asc' }, { id: 'asc' }],
        skip: ((filters.page ?? 1) - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, title: true, city: true, organizer: true, specialty: true, modality: true,
          startAt: true, endAt: true, allDay: true, ...this.viewer(authUserId),
        },
      }),
      table.count({ where }),
      table.groupBy({ by: ['city'], where: { status: 'PUBLISHED', city: { not: null } }, orderBy: { city: 'asc' } }),
      table.groupBy({ by: ['specialty'], where: { status: 'PUBLISHED', specialty: { not: null } }, orderBy: { specialty: 'asc' } }),
    ]);
    return { items, total, pageSize, cities: cities.map(row => row.city).filter(Boolean), specialties: specialties.map(row => row.specialty).filter(Boolean) };
  }

  listEvents(context: MeuredContext, params: { take: number; upcoming?: boolean }) {
    return this.prisma.meuredEvent.findMany({
      where: { status: 'PUBLISHED', ...(params.upcoming && { startAt: { gt: new Date() } }) },
      include: params.upcoming ? {
        rsvps: { where: { authUserId: context.authUserId }, select: { status: true } },
      } : undefined,
      orderBy: { startAt: 'asc' },
      take: params.take,
      omit: { searchKey: true },
    });
  }

  async getEvent(context: MeuredContext, id: string) {
    const event = await this.prisma.meuredEvent.findUnique({ where: { id }, include: this.viewer(context.authUserId), omit: { searchKey: true } });
    if (!event || event.status !== 'PUBLISHED') throw new NotFoundException('Evento no encontrado');
    return event;
  }

  async createEvent(context: MeuredContext, dto: CreateEventDto) {
    if (dto.organizerEntityId != null && (
      !['ENTITY_ADMIN', 'MEDICAL_ENTITY'].includes(context.activeProductRole) ||
      !context.productSubjectId || context.productSubjectId !== dto.organizerEntityId
    )) throw new ForbiddenException('La entidad no corresponde a la cuenta activa.');
    const title = dto.title.trim();
    const description = dto.description.trim();
    if (!title || !description) throw new BadRequestException('title/description requeridos');

    const startAt = new Date(dto.startAt);
    const endAt = new Date(dto.endAt);
    if (!(startAt instanceof Date) || Number.isNaN(startAt.getTime())) throw new BadRequestException('startAt invalido');
    if (!(endAt instanceof Date) || Number.isNaN(endAt.getTime())) throw new BadRequestException('endAt invalido');
    if (endAt <= startAt) throw new BadRequestException('endAt debe ser mayor a startAt');

    if (startAt <= new Date()) throw new BadRequestException('El inicio debe ser futuro.');
    const event = await this.prisma.meuredEvent.create({
      omit: { searchKey: true },
      data: {
        createdByAuthUserId: context.authUserId,
        organizerEntityId: dto.organizerEntityId ?? null,
        title,
        description,
        searchKey: normalizeSearch(title + ' ' + description),
        startAt,
        endAt,
        status: 'PUBLISHED',
      },
    });

    await this.publisher.publish('meured.events.event.created', {
      actorAuthUserId: context.authUserId,
      objectType: 'event',
      objectId: event.id,
      payload: {
        eventId: event.id,
        organizerEntityId: event.organizerEntityId,
        title: event.title,
        startAt: event.startAt.toISOString(),
      },
      occurredAt: event.createdAt.toISOString(),
    });

    return event;
  }

  getMyRsvp(context: MeuredContext, eventId: string) {
    return this.prisma.meuredEventRsvp.findUnique({
      where: { eventId_authUserId: { eventId, authUserId: context.authUserId } },
    });
  }

  async setMyRsvp(context: MeuredContext, eventId: string, dto: SetRsvpDto) {
    const event = await this.prisma.meuredEvent.findUnique({ where: { id: eventId }, select: { id: true, status: true, startAt: true } });
    if (!event || event.status !== 'PUBLISHED') throw new NotFoundException('Evento no encontrado');
    if (dto.status !== 'NONE' && event.startAt <= new Date()) {
      throw new BadRequestException('La inscripción ya está cerrada.');
    }

    if (dto.status === 'NONE') {
      await this.prisma.meuredEventRsvp.deleteMany({ where: { eventId, authUserId: context.authUserId } });
      await this.publisher.publish('meured.events.rsvp.removed', {
        actorAuthUserId: context.authUserId,
        objectType: 'eventRsvp',
        objectId: `${eventId}:${context.authUserId}`,
        payload: { eventId, status: 'NONE' },
        occurredAt: new Date().toISOString(),
      });
      return { ok: true, status: 'NONE' };
    }

    const rsvp = await this.prisma.meuredEventRsvp.upsert({
      where: { eventId_authUserId: { eventId, authUserId: context.authUserId } },
      create: { eventId, authUserId: context.authUserId, status: dto.status },
      update: { status: dto.status },
    });

    await this.publisher.publish('meured.events.rsvp.set', {
      actorAuthUserId: context.authUserId,
      objectType: 'eventRsvp',
      objectId: rsvp.id,
      payload: { eventId, status: rsvp.status },
      occurredAt: rsvp.updatedAt.toISOString(),
    });
    return { ok: true, rsvp };
  }
}
