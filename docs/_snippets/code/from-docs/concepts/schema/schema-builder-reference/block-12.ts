// Available on: string, number
s.string().identity();
s.number().identity();

// Not available on: date, boolean, object, array
// s.date().identity() // ❌ Error
// s.boolean().identity() // ❌ Error
// s.object({...}).identity() // ❌ Error
// s.array(s.string()).identity() // ❌ Error