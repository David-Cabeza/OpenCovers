import { defineMessages } from "../define";

// What the app says about a write that got no answer. `{what}` names it (guest, party, day, table), so that each
// message is about one write whatever is on the screen.
export default defineMessages({
  en: {
    "unsure.slow": "This is taking long, and we do not know yet if it was saved: {what}. You can wait here. If you close, you can send it again from this message.",
    "unsure.lost": "We do not know if it was saved: {what}. Press “{button}” again without changing anything: it is not duplicated. If you close to look in {where}, you can send it again from this message.",
    "unsure.closed": "We do not know if it was saved: {what}. Press “Send again”: if it was already saved, it is not duplicated. You can also look in {where}. If you type it again, another one is made.",
    "unsure.again": "Send again",
    "unsure.sending": "Sending again: {what}",
    "unsure.confirmed": "Confirmed. It was saved only once.",
    "unsure.refused": "It was not saved: {what}. {reason}",
    "unsure.cancelledSince": "It was saved and then someone cancelled it: {what}. If you still want it, make it again.",
    "unsure.agenda": "the agenda",
    "unsure.waitlist": "the waitlist",
  },
  es: {
    "unsure.slow": "Está tardando y todavía no sabemos si se ha guardado: {what}. Puedes esperar aquí. Si cierras, podrás enviarlo otra vez desde este aviso.",
    "unsure.lost": "No sabemos si se ha guardado: {what}. Vuelve a pulsar «{button}» sin cambiar nada: no se duplica. Si cierras para mirar {where}, podrás enviarlo otra vez desde este aviso.",
    "unsure.closed": "No sabemos si se ha guardado: {what}. Pulsa «Enviar otra vez»: si ya estaba guardado, no se duplica. También puedes mirar {where}. Si lo escribes de nuevo, se crea otro.",
    "unsure.again": "Enviar otra vez",
    "unsure.sending": "Enviando otra vez: {what}",
    "unsure.confirmed": "Confirmado. Se ha guardado una sola vez.",
    "unsure.refused": "No se ha guardado: {what}. {reason}",
    "unsure.cancelledSince": "Se guardó y después alguien lo canceló: {what}. Si todavía hace falta, créalo de nuevo.",
    "unsure.agenda": "la agenda",
    "unsure.waitlist": "la lista de espera",
  },
});
