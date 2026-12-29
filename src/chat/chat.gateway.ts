import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { ChatService } from './chat.service';
import { jwtSecret } from '../auth/jwt-secret';
import { corsOriginOption } from '../common/cors-origins';
import { RedisService } from '../common/redis.service';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';

interface RateBucket {
  count: number;
  resetAt: number;
}

interface JwtUser {
  sub: string;
  email: string;
  role: string;
}

@WebSocketGateway({
  namespace: '/chat',
  cors: { origin: corsOriginOption(), credentials: true },
  maxHttpBufferSize: 1_000_000, // reject oversized socket payloads
  pingInterval: 25_000,
  pingTimeout: 20_000,
})
export class ChatGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(ChatGateway.name);
  private readonly signingSecret: string;
  private readonly msgBuckets = new Map<string, RateBucket>();

  constructor(
    private chat: ChatService,
    private prisma: PrismaService,
    private jwt: JwtService,
    private config: ConfigService,
    private redisService: RedisService,
  ) {
    // Throws in production when JWT_SECRET is missing/weak (see jwt-secret).
    this.signingSecret = jwtSecret(config);
  }

  /** Setup Redis adapter once the Socket.IO server is initialised. */
  afterInit(server: Server) {
    if (!this.redisService.isAvailable()) return;
    const pubClient = createClient({ url: this.config.get('REDIS_URL') });
    const subClient = pubClient.duplicate();
    Promise.all([pubClient.connect(), subClient.connect()])
      .then(() => {
        if (this.server) {
          this.server.adapter(createAdapter(pubClient, subClient));
          this.logger.log('Chat Redis adapter attached');
        }
      })
      .catch((e) => this.logger.error(`Redis pub/sub error: ${e.message}`));
  }

  /** Simple per-user rate limiter: 30 messages per minute per user. */
  private checkMsgRate(userId: string): boolean {
    const now = Date.now();
    const bucket = this.msgBuckets.get(userId);
    if (!bucket || now >= bucket.resetAt) {
      this.msgBuckets.set(userId, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    bucket.count += 1;
    if (bucket.count > 30) {
      return false;
    }
    return true;
  }

  private cleanupMsgBuckets() {
    const now = Date.now();
    if (this.msgBuckets.size > 5_000) {
      for (const [uid, b] of this.msgBuckets) {
        if (now >= b.resetAt) this.msgBuckets.delete(uid);
      }
    }
  }

  async handleConnection(client: Socket) {
    try {
      const token = this.extractToken(client);
      const payload = await this.jwt.verifyAsync<JwtUser>(token, {
        secret: this.signingSecret,
      });

      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, isBanned: true },
      });
      if (!user || user.isBanned) throw new UnauthorizedException();

      (client as any).userId = user.id;
    } catch {
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: Socket) {
    // Cleanup on disconnect
    const userId = (client as any).userId;
    if (userId) {
      // Optionally track disconnect time
    }
  }

  @SubscribeMessage('joinDeal')
  async handleJoin(@MessageBody() data: { dealId: string }, @ConnectedSocket() client: Socket) {
    const userId = (client as any).userId;
    await this.chat.assertDealParticipant(data.dealId, userId);
    await client.join(`deal:${data.dealId}`);
    // Mark previously sent messages as read.
    await this.chat.markDealRead(data.dealId, userId);
    return { event: 'joined', dealId: data.dealId };
  }

  @SubscribeMessage('sendMessage')
  async handleMessage(
    @MessageBody() data: { dealId: string; content: string },
    @ConnectedSocket() client: Socket,
  ) {
    const userId = (client as any).userId;
    if (!this.checkMsgRate(userId)) {
      client.emit('error', { code: 'RATE_LIMITED', message: 'Too many messages. Slow down.' });
      return;
    }
    const message = await this.chat.saveMessage(userId, data.content, data.dealId);
    this.server.to(`deal:${data.dealId}`).emit('newMessage', message);
    return message;
  }

  @SubscribeMessage('markRead')
  async handleMarkRead(@MessageBody() data: { dealId: string }, @ConnectedSocket() client: Socket) {
    const userId = (client as any).userId;
    await this.chat.markDealRead(data.dealId, userId);
    this.server.to(`deal:${data.dealId}`).emit('readReceipt', { dealId: data.dealId, readerId: userId });
    return { ok: true };
  }

  private extractToken(client: Socket): string {
    const auth = client.handshake.auth as any;
    if (auth?.token) return auth.token;
    const header = client.handshake.headers?.authorization as string | undefined;
    if (header?.startsWith('Bearer ')) return header.slice(7);
    throw new UnauthorizedException();
  }
}
