/**
 * ИИ Аналитика читает госномера на фото для инвентаризации (решение владельца 25.12, inventory.js).
 * Списка наших номеров ИИ не видит — иначе «узнал» бы номер из списка вместо того, что на табличке.
 * Модели парка даём: по ним код проверяет, та ли это машина.
 */
import { askStructured, photoContent } from './claude.js';
import { str, obj } from './recognize.js';

const SCHEMA = obj({
  vehicles: {
    type: 'array',
    items: obj({
      number: str,
      plate: str,
      legible: { type: 'string', enum: ['clear', 'partly', 'no'] },
      kind: { type: 'string', enum: ['car', 'scooter', 'motorcycle', 'unknown'] },
      brand: str,
      model: str
    })
  }
});

const SYSTEM = `You read Thai licence plates on photos taken during a stock check of a rental company (cars, scooters, motorcycles).
List every vehicle whose licence plate is visible in the photo, one entry per vehicle, left to right.
- number: ONLY the last group of 1–4 digits of the plate (the serial number). A Thai plate is «1กข 1234»: an optional leading digit, Thai letters, then the number. The leading digit before the letters is NOT part of the number. On motorcycle plates the number is the bottom line. Digits only, no spaces.
- plate: the whole plate as you see it, with the Thai letters.
- legible: «clear» — every digit of the number is sharp and certain; «partly» — a digit is blurred, hidden, cut off or could be another digit; «no» — the plate is there but the number cannot be read (number is then empty).
- kind, brand, model: judge by the vehicle itself, not by the plate. If it looks like one of the company models, write that model name exactly as in the list. Not sure of the model — leave it empty; not sure of the brand — leave it empty.
Never guess digits: 3/8, 5/6, 1/7, 0/8 that you cannot tell apart mean «partly».
Vehicles in the background without a visible plate — skip. If no plate is visible anywhere, but the photo clearly shows a vehicle, return one entry for it with legible «no». No vehicle at all — an empty list.`;

/** image — { type, data }; models — названия моделей парка. → [{ number, plate, legible, kind, brand, model }] */
export async function readPlates(image, models = []) {
  const { result } = await askStructured({
    system: SYSTEM,
    content: photoContent([image], `Company models: ${models.join('; ')}.\nRead the plates on this photo.`),
    schema: SCHEMA, purpose: 'inventory_plate', bot: 'analyst', effort: 'medium', staff: null
  });
  return Array.isArray(result?.vehicles) ? result.vehicles : [];
}
