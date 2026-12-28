import { NextResponse } from "next/server";

export async function POST(request: Request) {
  try {
    await request.json();
  } catch {
    return NextResponse.json(
      { success: false, message: "Invalid JSON body" },
      { status: 400 },
    );
  }

  return NextResponse.json({
    success: true,
    skipped: true,
    message: "Customer dispatch email is disabled.",
  });
}
