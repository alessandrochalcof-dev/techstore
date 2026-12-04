import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import { Repository } from 'typeorm';
import { AppConfig } from '../config';
import { Role } from '../users/role.enum';
import { User } from '../users/user.entity';
import { LoginDto, RegisterDto, TokensDto, UserDto } from './dto/credentials.dto';
import { CONFIG, JwtPayload } from './jwt-payload';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async register(dto: RegisterDto, role: Role = Role.Customer): Promise<UserDto> {
    const exists = await this.users.findOne({ where: { email: dto.email } });
    if (exists) throw new ConflictException('El email ya está registrado');
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    const user = await this.users.save(this.users.create({ email: dto.email, passwordHash, role }));
    return toUserDto(user);
  }

  async login(dto: LoginDto): Promise<TokensDto> {
    const user = await this.users.findOne({ where: { email: dto.email } });
    const valid = user ? await argon2.verify(user.passwordHash, dto.password) : false;
    if (!user || !valid) throw new UnauthorizedException('Credenciales inválidas');
    return this.issueTokens(user);
  }

  async refresh(refreshToken: string): Promise<TokensDto> {
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(refreshToken, {
        secret: this.config.jwt.refreshSecret,
        issuer: this.config.jwt.issuer,
      });
    } catch {
      throw new UnauthorizedException('Refresh token inválido');
    }
    const user = await this.users.findOne({ where: { id: payload.sub } });
    const matches =
      user?.refreshTokenHash != null && (await argon2.verify(user.refreshTokenHash, refreshToken));
    if (!user || !matches) throw new UnauthorizedException('Refresh token revocado');
    return this.issueTokens(user);
  }

  async me(userId: string): Promise<UserDto> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Usuario no encontrado');
    return toUserDto(user);
  }

  async listUsers(): Promise<UserDto[]> {
    const users = await this.users.find({ order: { createdAt: 'ASC' } });
    return users.map(toUserDto);
  }

  /** Emite access + refresh y guarda el hash del refresh (rotación: el anterior queda inválido). */
  private async issueTokens(user: User): Promise<TokensDto> {
    const payload: JwtPayload = { sub: user.id, email: user.email, role: user.role };
    const { issuer, accessSecret, accessTtl, refreshSecret, refreshTtl } = this.config.jwt;
    const accessToken = await this.jwt.signAsync(payload, {
      secret: accessSecret,
      expiresIn: accessTtl,
      issuer,
    });
    const refreshToken = await this.jwt.signAsync(payload, {
      secret: refreshSecret,
      expiresIn: refreshTtl,
      issuer,
      jwtid: crypto.randomUUID(),
    });
    user.refreshTokenHash = await argon2.hash(refreshToken, { type: argon2.argon2id });
    await this.users.save(user);
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: accessTtl };
  }
}

function toUserDto(u: User): UserDto {
  return { id: u.id, email: u.email, role: u.role, createdAt: u.createdAt };
}
