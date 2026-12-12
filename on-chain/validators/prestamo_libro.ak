use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, sha2_256}
use aiken/interval.{Finite}
use cardano/address.{VerificationKey}
use cardano/assets.{lovelace_of}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/authorization

// La ficha pegada a la caja: quiénes son, hasta cuándo,
// y la huella de la palabra secreta (nunca la palabra)
pub type PrestamoDatum {
  dueno: VerificationKeyHash,
  lector: VerificationKeyHash,
  fecha_limite: Int,
  clave_hash: ByteArray,
}

// Las dos formas de abrir la caja
pub type AccionLibro {
  Devolver { clave: ByteArray }
  ReclamarGarantia
}

// El chequeo de firma es el de la ContractsLibrary de IOG
fn firmo(llave: VerificationKeyHash, tx: Transaction) -> Bool {
  authorization.is_authorized(
    VerificationKey(llave),
    tx.extra_signatories,
    tx.withdrawals,
  )
}

validator prestamo_libro {
  spend(
    datum_opt: Option<PrestamoDatum>,
    redeemer: AccionLibro,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum_opt

    when redeemer is {
      // Devolución: las dos firmas, la palabra secreta,
      // y la garantía vuelve completa al lector
      Devolver { clave } -> {
        expect Some(mi_input) =
          list.find(self.inputs, fn(i) { i.output_reference == own_ref })
        let garantia = lovelace_of(mi_input.output.value)
        let firmo_dueno = firmo(datum.dueno, self)
        let firmo_lector = firmo(datum.lector, self)
        let palabra_correcta = sha2_256(clave) == datum.clave_hash
        let lector_cobra =
          list.any(
            self.outputs,
            fn(o) {
              let es_del_lector =
                o.address.payment_credential == VerificationKey(datum.lector)
              let alcanza = lovelace_of(o.value) >= garantia
              es_del_lector && alcanza
            },
          )
        firmo_dueno && firmo_lector && palabra_correcta && lector_cobra
      }

      // Pasó la fecha límite: el dueño se queda con la garantía
      ReclamarGarantia -> {
        let firmo_dueno = firmo(datum.dueno, self)
        let vencio_plazo =
          when self.validity_range.lower_bound.bound_type is {
            Finite(ahora) -> ahora > datum.fecha_limite
            _ -> False
          }
        firmo_dueno && vencio_plazo
      }
    }
  }

  else(_) {
    fail
  }
}
