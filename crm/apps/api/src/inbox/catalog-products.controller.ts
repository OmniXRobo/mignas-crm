import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  type CatalogManageView,
  catalogProductFieldsSchema,
  createCatalogSchema,
  MAX_PRODUCT_IMAGE_BYTES,
} from '@flydesk/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { Can, Public, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { CatalogProductsService, type UploadedProductImage } from './catalog-products.service.js';

/** Meta's product item ids are digits. */
const PRODUCT_ID = /^\d{5,30}$/;
const productId = (id: string): string => {
  if (!PRODUCT_ID.test(id)) throw Problem.notFound();
  return id;
};
const photo = FileInterceptor('file', {
  limits: { fileSize: MAX_PRODUCT_IMAGE_BYTES + 1, files: 1 },
});

/** Adding, changing and removing the WhatsApp catalogue's products (ADR 0063). */
@ApiTags('inbox')
@Controller('inbox/channels/:id/catalog')
export class CatalogProductsController {
  constructor(private readonly products: CatalogProductsService) {}

  @Can('catalog.manage')
  @Get('products')
  view(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CatalogManageView> {
    return this.products.view(actor, id);
  }

  /** Multipart: `data` (JSON, catalogProductSchema) and `file`, the product's photo. */
  @Can('catalog.manage')
  @Post('products')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(photo)
  create(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedProductImage | undefined,
    @Body(new ZodPipe(catalogProductFieldsSchema))
    fields: z.output<typeof catalogProductFieldsSchema>,
  ): Promise<CatalogManageView> {
    return this.products.create(actor, id, fields.data, file);
  }

  @Can('catalog.manage')
  @Post('products/:productId')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(photo)
  update(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('productId') product: string,
    @UploadedFile() file: UploadedProductImage | undefined,
    @Body(new ZodPipe(catalogProductFieldsSchema))
    fields: z.output<typeof catalogProductFieldsSchema>,
  ): Promise<CatalogManageView> {
    return this.products.update(actor, id, productId(product), fields.data, file);
  }

  @Can('catalog.manage')
  @Delete('products/:productId')
  remove(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('productId') product: string,
  ): Promise<CatalogManageView> {
    return this.products.remove(actor, id, productId(product));
  }

  /** A new catalogue for the number, made in the business's Commerce Manager. */
  @Can('integration.manage')
  @Post('new')
  @ApiZodBody(createCatalogSchema)
  createCatalog(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(createCatalogSchema) body: z.output<typeof createCatalogSchema>,
  ): Promise<CatalogManageView> {
    return this.products.createCatalog(actor, id, body);
  }
}

/**
 * Product photos the CRM uploaded, for Meta to fetch when it builds the catalogue. Public by
 * necessity; each name is 192 random bits.
 */
@ApiTags('inbox')
@Controller('catalog/images')
@Public()
@SkipThrottle()
export class CatalogImagesController {
  constructor(private readonly products: CatalogProductsService) {}

  @Get(':file')
  @ApiExcludeEndpoint()
  async image(@Param('file') file: string, @Res() res: Response): Promise<void> {
    await this.products.publicImage(file, res);
  }
}
