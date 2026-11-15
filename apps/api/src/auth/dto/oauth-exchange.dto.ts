import { IsString, MinLength } from 'class-validator';

export class OauthExchangeDto {
  @IsString()
  @MinLength(1)
  code!: string;
}
