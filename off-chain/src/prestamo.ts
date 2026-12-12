import {
  applyParamsToScript,
  BuiltinByteString,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  Integer,
  ISubmitter,
  mConStr0,
  mConStr1,
  NetworkInput,
  output,
  spend,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import {
  bundledBlueprint,
  findValidator,
  LANGUAGE_VERSION,
} from "./contract.js";

/** Lee la cadena y envía transacciones. */
export type PrestamoProvider = IFetcher & ISubmitter;

export type PrestamoContractInput = {
  provider: PrestamoProvider;
  network: NetworkInput;
  /** Quien paga las comisiones y firma. */
  wallet: TxWallet;
};

// Margen para que el plazo ya esté vencido para la cadena (2 segundos).
const MARGEN_MS = 2_000;

const aHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

// La palabra se guarda sin espacios sobrantes y en minúsculas,
// así "Rayuela" y " rayuela " valen lo mismo.
const normalizar = (palabra: string): string => palabra.trim().toLowerCase();

/** La palabra secreta como bytes (en hexa): es lo que se muestra al devolver. */
export const palabraAHex = (palabra: string): string =>
  aHex(new TextEncoder().encode(normalizar(palabra)));

/** La "huella" (SHA-256) de la palabra: es lo único que queda en la cadena. */
export const huellaDePalabra = async (palabra: string): Promise<string> => {
  const bytes = new TextEncoder().encode(normalizar(palabra));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return aHex(new Uint8Array(digest));
};

export class PrestamoLibroContract {
  private readonly provider: PrestamoProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly scriptCode: string;
  public readonly scriptAddress: string;

  constructor(input: PrestamoContractInput) {
    if (bundledBlueprint === null) {
      throw new Error("No hay blueprint: corré `just build` primero.");
    }
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({
      network: input.network,
      provider: input.provider,
    });
    this.scriptCode = applyParamsToScript(
      findValidator(bundledBlueprint, "prestamo_libro.spend"),
      [],
    );
    this.scriptAddress = this.builder.scriptAddress({
      code: this.scriptCode,
      version: LANGUAGE_VERSION,
    });
  }

  /** El lector deja la garantía bloqueada; se guarda la huella de la palabra. */
  pedirPrestamo = async (
    duenoAddress: string,
    lectorAddress: string,
    garantiaLovelace: bigint,
    fechaLimiteMs: number,
    palabra: string,
  ): Promise<BuiltTx> => {
    const duenoPkh = deserializeAddress(duenoAddress).pubKeyHash;
    const lectorPkh = deserializeAddress(lectorAddress).pubKeyHash;
    const huella = await huellaDePalabra(palabra);

    return this.builder.build(
      output({
        address: this.scriptAddress,
        value: { lovelace: garantiaLovelace },
        datum: {
          type: "inline",
          data: mConStr0([duenoPkh, lectorPkh, fechaLimiteMs, huella]),
        },
        label: "prestamo",
      }),
      { payer: this.wallet },
    );
  };

  /** Devolución: palabra secreta + firma de los dos. La garantía vuelve al lector. */
  devolverMaterial = async (
    prestamoUtxo: UTxO,
    duenoAddress: string,
    lectorAddress: string,
    palabra: string,
  ): Promise<BuiltTx> => {
    const duenoPkh = deserializeAddress(duenoAddress).pubKeyHash;
    const lectorPkh = deserializeAddress(lectorAddress).pubKeyHash;
    const garantia = BigInt(
      prestamoUtxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ??
        "0",
    );

    return this.builder.build(
      [
        spend.plutus({
          utxo: prestamoUtxo,
          script: { code: this.scriptCode, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([palabraAHex(palabra)]) },
          label: "prestamo",
        }),
        output({ address: lectorAddress, value: { lovelace: garantia } }),
        guard.pubKey({ keyHash: duenoPkh }),
        guard.pubKey({ keyHash: lectorPkh }),
      ],
      { payer: this.wallet },
    );
  };

  /** Pasó el plazo: el dueño se queda con la garantía. */
  reclamarGarantia = async (
    prestamoUtxo: UTxO,
    duenoAddress: string,
  ): Promise<BuiltTx> => {
    const duenoPkh = deserializeAddress(duenoAddress).pubKeyHash;
    const datum = deserializeDatum<{
      fields: [BuiltinByteString, BuiltinByteString, Integer, BuiltinByteString];
    }>(prestamoUtxo.output.plutusData!);
    const fechaLimite = Number(datum.fields[2].int);
    const desde = fechaLimite + MARGEN_MS;

    return this.builder.build(
      [
        spend.plutus({
          utxo: prestamoUtxo,
          script: { code: this.scriptCode, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          label: "prestamo",
        }),
        guard.pubKey({ keyHash: duenoPkh }),
        validity({ from: desde, until: desde + 3_600_000 }),
      ],
      { payer: this.wallet },
    );
  };

  /** Busca el UTxO del préstamo creado por una transacción. */
  getPrestamoUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find((u) => u.output.address === this.scriptAddress);
  };
}
