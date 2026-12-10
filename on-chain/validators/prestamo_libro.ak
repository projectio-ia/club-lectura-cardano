use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/transaction.{OutputReference, Transaction}

// Los datos que se guardan junto con la plata de garantía
pub type PrestamoDatum {
  dueno: VerificationKeyHash,
  lector: VerificationKeyHash,
  fecha_limite: Int,
}

// Las dos acciones posibles para destrabar la plata
pub type AccionLibro {
  Devolver
  ReclamarGarantia
}

validator prestamo_libro {
  spend(
    datum_opt: Option<PrestamoDatum>,
    redeemer: AccionLibro,
    _own_ref: OutputReference,
    self: Transaction,
  ) {
    // Verificamos que el préstamo tenga datos cargados
    expect Some(datum) = datum_opt

    when redeemer is {
      // Caso 1: El lector devolvió el libro y el dueño confirma con su firma
      Devolver -> list.has(self.extra_signatories, datum.dueno)

      // Caso 2: Pasó la fecha límite y el dueño reclama la garantía
      ReclamarGarantia -> {
        let firmo_dueno = list.has(self.extra_signatories, datum.dueno)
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