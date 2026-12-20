import { PasskeyController } from './passkey.controller';
import { PasskeyService } from './passkey.service';
import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AccessControlService } from '../common/auth/access-control.service';
import { CryptoService } from '../common/crypto/crypto.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { SessionService } from './session.service';

@Global()
@Module({
  // Secrets are passed per call (access vs MFA-challenge keys), never a module-wide default.
  imports: [JwtModule.register({})],
  controllers: [AuthController, PasskeyController],
  providers: [AuthService, SessionService, MfaService, CryptoService, AccessControlService, PasskeyService],
  exports: [AuthService, SessionService, MfaService, CryptoService, AccessControlService, JwtModule],
})
export class AuthModule {}
