import { defineMessages } from "../define";

// What the app says about a write that got no answer. `{what}` names it (guest, party, day, table), so that each
// message is about one write whatever is on the screen.
export default defineMessages({
  en: {
    "unsure.slow": "This is taking long, and we do not know yet if it was saved: {what}. You can wait here. If you close, you can send it again from this message.",
    "unsure.lost": "We do not know if it was saved: {what}. Press “{button}” again without changing anything: it is not duplicated. If you close to look in {where}, you can send it again from this message.",
    "unsure.closed": "We do not know if it was saved: {what}. Press “Send again” and it is not duplicated, unless you have already typed it again. If you remove this message you lose the button: look in {where} first.",
    "unsure.twinSaved": "We do not know if it was saved: {what}. Another one that may be the same is already saved: {other}. Look in {where}: if one is missing, make it again; if there is one too many, cancel it.",
    "unsure.twinSent": "We do not know if it was saved: {what}. Another one that may be the same was sent too, also without confirmation: {other}. Look in {where}: if one is missing, make it again; if there is one too many, cancel it.",
    "unsure.savedToo": "It was saved: {what}. Another one that may be the same was sent too: {other}. Look in {where}: if there is one too many, cancel it.",
    "unsure.again": "Send again",
    "unsure.sending": "Sending again: {what}",
    "unsure.confirmed": "Confirmed. It was saved only once.",
    "unsure.refused": "It was not saved: {what}. {reason}",
    "unsure.cancelledSince": "It was saved and then someone cancelled it: {what}. If you still want it, make it again.",
    "unsure.cancelledToo": "It was saved and then someone cancelled it: {what}. Another one that may be the same was sent too: {other}. Look in {where} before you make it again.",
    "unsure.leftBooking": "When the session ended, a reservation was left unconfirmed. Look in the agenda after you sign in.",
    "unsure.leftWaitlist": "When the session ended, a waitlist entry was left unconfirmed. Look in the waitlist after you sign in.",
    "unsure.agenda": "the agenda",
    "unsure.waitlist": "the waitlist",
  },
  es: {
    "unsure.slow": "Está tardando y todavía no sabemos si se ha guardado: {what}. Puedes esperar aquí. Si cierras, podrás enviarlo otra vez desde este aviso.",
    "unsure.lost": "No sabemos si se ha guardado: {what}. Vuelve a pulsar «{button}» sin cambiar nada: no se duplica. Si cierras para mirar {where}, podrás enviarlo otra vez desde este aviso.",
    "unsure.closed": "No sabemos si se ha guardado: {what}. Pulsa «Enviar otra vez» y no se duplica, salvo que ya lo hayas escrito de nuevo. Si quitas este aviso, pierdes el botón: mira antes {where}.",
    "unsure.twinSaved": "No sabemos si se ha guardado: {what}. Ya hay otra guardada que puede ser la misma: {other}. Mira {where}: si falta una, créala de nuevo; si sobra una, cancélala.",
    "unsure.twinSent": "No sabemos si se ha guardado: {what}. También se envió otra que puede ser la misma y está sin confirmar: {other}. Mira {where}: si falta una, créala de nuevo; si sobra una, cancélala.",
    "unsure.savedToo": "Se ha guardado: {what}. También se envió otra que puede ser la misma: {other}. Mira {where}: si sobra una, cancélala.",
    "unsure.again": "Enviar otra vez",
    "unsure.sending": "Enviando otra vez: {what}",
    "unsure.confirmed": "Confirmado. Se ha guardado una sola vez.",
    "unsure.refused": "No se ha guardado: {what}. {reason}",
    "unsure.cancelledSince": "Se guardó y después alguien lo canceló: {what}. Si todavía hace falta, créalo de nuevo.",
    "unsure.cancelledToo": "Se guardó y después alguien lo canceló: {what}. También se envió otra que puede ser la misma: {other}. Mira {where} antes de crearlo de nuevo.",
    "unsure.leftBooking": "Al cerrarse la sesión quedó una reserva sin confirmar. Mira la agenda cuando entres.",
    "unsure.leftWaitlist": "Al cerrarse la sesión quedó un cliente de la lista de espera sin confirmar. Mira la lista de espera cuando entres.",
    "unsure.agenda": "la agenda",
    "unsure.waitlist": "la lista de espera",
  },
});
