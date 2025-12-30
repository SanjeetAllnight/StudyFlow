"use client";

import Link from "next/link";
import { motion } from "framer-motion";

export default function Header() {
  return (
    <motion.header
      initial={{ y: -20, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.3 }}
      className="fixed top-0 left-0 right-0 z-50 bg-white/98 backdrop-blur-md border-b border-gray-100 shadow-sm"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-20">
          <Link href="/" className="flex items-center space-x-3 group">
            <div className="flex items-center space-x-3">
              <div className="w-1 h-8 bg-blue-600 rounded-full"></div>
              <motion.div
                whileHover={{ x: 2 }}
                className="flex flex-col"
              >
                <span className="text-2xl font-bold text-slate-900 tracking-tight group-hover:text-blue-600 transition-colors">
                  StudyFlow
                </span>
                <span className="text-xs text-slate-500 -mt-0.5 font-normal">
                  Plan smarter. Study better.
                </span>
              </motion.div>
            </div>
          </Link>
          <nav className="flex items-center space-x-6">
            <Link
              href="/dashboard"
              className="text-sm font-medium text-slate-600 hover:text-blue-600 transition-colors relative after:absolute after:bottom-0 after:left-0 after:w-0 after:h-0.5 after:bg-blue-600 after:transition-all hover:after:w-full"
            >
              Dashboard
            </Link>
          </nav>
        </div>
      </div>
    </motion.header>
  );
}

