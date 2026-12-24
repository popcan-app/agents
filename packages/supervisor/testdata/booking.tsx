import { useEffect, useState, type FormEvent } from "react"
import { bookings, s, server } from "popcan/public"

export const meta = { title: "Book a call", description: "30 minutes, Tuesday or Thursday" }

const calls = bookings({
  zone: "Europe/Berlin",
  days: ["tue", "thu"],
  from: "14:00",
  to: "18:00",
  minutes: 30,
  gapMinutes: 10,
  noticeHours: 12,
  aheadDays: 21,
  perDay: 4,
  confirm: true,
})

export const freeTimes = server({ input: s.object({}), output: s.array(s.integer()), needs: ["calendar.free"] }, () =>
  calls.free(),
)

export const book = server(
  {
    input: s.object({ start: s.integer(), name: s.string({ minLength: 1, maxLength: 80 }) }),
    output: s.object({ status: s.enum(["booked", "requested", "taken"]) }),
    needs: ["calendar.book"],
    mutates: true,
  },
  (input) => calls.book(input),
)

export default function Book() {
  const [times, setTimes] = useState<number[]>([])
  const [start, setStart] = useState<number>()
  const [status, setStatus] = useState("")
  useEffect(() => void freeTimes({}).then(setTimes), [])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (start === undefined) return
    const name = new FormData(e.currentTarget).get("name") as string
    setStatus((await book({ start, name })).status)
  }

  return (
    <form onSubmit={submit}>
      <h1>Book 30 minutes</h1>
      {times.map((t) => (
        <button type="button" key={t} aria-pressed={t === start} onClick={() => setStart(t)}>
          {new Date(t * 1000).toLocaleString()}
        </button>
      ))}
      <label>
        Name <input name="name" required maxLength={80} />
      </label>
      <button disabled={start === undefined}>Book</button>
      <p role="status">{status}</p>
    </form>
  )
}
